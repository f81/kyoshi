import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { AgentDefaults, Notebook, ServerEvent, TeachingMode } from "../shared/types.ts";
import { NotebookStore, normalizeNotebook, removeSessionDir } from "./store.ts";
import { listSources, openSource } from "./sources.ts";
import { TurnError, TurnRunner, type AgentPatch, type UploadedFile } from "./turns.ts";
import { normalizeAgentCommand, writeAgentCommand, writeAgentDefaults } from "./workspace.ts";
import { AgentRegistry } from "./agent-registry.ts";

const WEB_ROOT = new URL("../../dist/web", import.meta.url).pathname;

const SOURCE_ASSET_TYPES: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".png": "image/png",
	".apng": "image/apng",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".bmp": "image/bmp",
	".svg": "image/svg+xml",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".eot": "application/vnd.ms-fontobject",
};

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS_TOTAL_BYTES = 50 * 1024 * 1024;
/** Notebook ids and stored attachment names; both become path segments. */
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;
const SAFE_ATTACHMENT = /^[A-Za-z0-9_-]+(?:\.[a-z0-9]{1,10})?$/;

/** Validates `{ name, mimeType, data(base64) }[]` from a prompt body; a string is the error. */
function parseUploads(value: unknown): UploadedFile[] | string {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return "attachments must be an array";
	if (value.length > MAX_ATTACHMENTS) return `at most ${MAX_ATTACHMENTS} attachments`;
	const files: UploadedFile[] = [];
	let total = 0;
	for (const item of value as { name?: unknown; mimeType?: unknown; data?: unknown }[]) {
		if (typeof item?.name !== "string" || typeof item.data !== "string" || typeof item.mimeType !== "string") return "bad attachment";
		const name = item.name.replace(/[\\/\0-\x1f]/g, "_").slice(0, 255) || "file";
		const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(item.mimeType) ? item.mimeType.toLowerCase() : "application/octet-stream";
		const data = Buffer.from(item.data, "base64");
		if (data.byteLength > MAX_ATTACHMENT_BYTES) return `${name} is larger than 20 MB`;
		total += data.byteLength;
		if (total > MAX_ATTACHMENTS_TOTAL_BYTES) return "attachments exceed 50 MB in total";
		files.push({ name, mimeType, data });
	}
	return files;
}

function sourceResponse(file: Blob, sourcePath: string, asset = false): Response {
	const extension = path.extname(sourcePath).toLowerCase();
	const assetType = SOURCE_ASSET_TYPES[extension];
	const headers: Record<string, string> = {
		"x-content-type-options": "nosniff",
		"referrer-policy": "no-referrer",
		// Workspace files are never trusted application documents, even when
		// opened directly instead of through the preview's opaque iframe.
		"content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
	};
	if (asset && assetType) headers["content-type"] = assetType;
	if ([".html", ".htm", ".xhtml"].includes(extension)) {
		headers["content-type"] = "text/plain; charset=utf-8";
		headers["content-disposition"] = "attachment";
	}
	// WebKit disables its PDF plugin in sandboxed documents, leaving a blank
	// frame. PDFs render in the browser's own viewer, never as app-origin
	// script, so they only need to stay unframeable by other sites.
	if (extension === ".pdf") {
		headers["content-type"] = "application/pdf";
		headers["content-security-policy"] = "default-src 'none'; frame-ancestors 'self'";
	}
	// The sandbox deliberately has an opaque origin. Fonts require CORS,
	// unlike ordinary stylesheet/image subresources; no API receives it.
	if (asset && (assetType?.startsWith("font/") || extension === ".eot")) {
		headers["access-control-allow-origin"] = "*";
	}
	return new Response(file, { headers });
}

function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", ...headers },
	});
}

function errorResponse(message: string, status: number): Response {
	return json({ error: message }, status);
}

function hostAllowed(hostHeader: string): boolean {
	const hostname = hostHeader.split(":")[0]!.toLowerCase();
	if (hostname === "localhost" || hostname === "127.0.0.1") return true;
	return hostname.endsWith(".localhost");
}

function originAllowed(origin: string, hostHeader: string): boolean {
	try {
		return new URL(origin).host.toLowerCase() === hostHeader.toLowerCase();
	} catch {
		return false;
	}
}

async function readJson(req: Request): Promise<unknown> {
	try {
		return await req.json();
	} catch {
		return null;
	}
}

export interface StartServerOptions {
	root: string;
	kyoshiDir: string;
	config: { agentCommand: string | null; model: string | null; thinking: string; port: number };
	/** Agent list client; tests inject one with a local list and PATH lookup. */
	registry?: AgentRegistry;
	port?: number;
}

export interface KyoshiServer {
	server: Bun.Server<undefined>;
	port: number;
	runner: (id: string) => TurnRunner;
	shutdown: () => void;
}

export async function startServer(opts: StartServerOptions): Promise<KyoshiServer> {
	const store = new NotebookStore(opts.kyoshiDir);
	const runners = new Map<string, TurnRunner>();
	// Shared by reference with every runner, so a saved default applies to the next spawn.
	const defaults: AgentDefaults = { model: opts.config.model, thinking: opts.config.thinking };
	const config = { agentCommand: opts.config.agentCommand === null ? null : normalizeAgentCommand(opts.config.agentCommand) };
	const registry = opts.registry ?? new AgentRegistry();
	let settingsChanging = false;

	const runner = (id: string): TurnRunner => {
		let r = runners.get(id);
		if (!r) {
			let notebook: Notebook;
			try {
				notebook = normalizeNotebook(JSON.parse(readFileSync(path.join(opts.kyoshiDir, "notebooks", `${id}.json`), "utf8")) as Notebook);
			} catch {
				const now = new Date().toISOString();
				notebook = {
					id,
					title: "Untitled notebook",
					teachingMode: "standard",
					format: "notebook",
					createdAt: now,
					updatedAt: now,
					version: 1,
					cells: [],
					turns: {},
				};
				void store.saveNotebook(notebook);
			}
			r = new TurnRunner({
				root: opts.root,
				kyoshiDir: opts.kyoshiDir,
				config,
				defaults,
				store,
				notebook,
			});
			runners.set(id, r);
		}
		return r;
	};

	async function handle(req: Request, url: URL): Promise<Response> {
		const segs = url.pathname.split("/").filter(Boolean);

		if (segs[0] !== "api") return staticResponse(url.pathname);

		if (segs.length === 2 && segs[1] === "agents" && req.method === "GET") {
			try {
				return json({ agents: await registry.list() });
			} catch (error) {
				return errorResponse(error instanceof Error ? error.message : String(error), 502);
			}
		}

		if (segs.length === 3 && segs[1] === "workspace" && segs[2] === "settings") {
			if (req.method === "GET") return json({ agentCommand: config.agentCommand });
			if (req.method === "PATCH") {
				const body = await readJson(req);
				const fields = body && typeof body === "object" && !Array.isArray(body) ? body : null;
				const busy = () => settingsChanging || [...runners.values()].some((r) => r.busy);
				let command: string;
				if (fields && "agentId" in fields) {
					// A listed agent: save the command that runs it here. Kyoshi never installs agents.
					if (typeof fields.agentId !== "string") return errorResponse("agentId must be a string", 400);
					let agents;
					try {
						agents = await registry.list();
					} catch (error) {
						return errorResponse(error instanceof Error ? error.message : String(error), 502);
					}
					const agent = agents.find((candidate) => candidate.id === fields.agentId);
					if (!agent) return errorResponse(`Unknown agent "${fields.agentId}".`, 400);
					if (!agent.command) return errorResponse(`${agent.name} can't run here: ${agent.unavailable}.`, 400);
					command = agent.command;
				} else if (fields && "agentCommand" in fields) {
					try {
						command = normalizeAgentCommand(fields.agentCommand);
					} catch (error) {
						return errorResponse(error instanceof Error ? error.message : String(error), 400);
					}
				} else {
					return errorResponse("agentCommand or agentId is required", 400);
				}
				if (busy()) return errorResponse("workspace_busy", 409);
				if (command === config.agentCommand) return json({ agentCommand: command });
				settingsChanging = true;
				try {
					await Promise.all([...runners.values()].map((r) => r.closeAgent()));
					await writeAgentCommand(opts.kyoshiDir, command);
					config.agentCommand = command;
					return json({ agentCommand: command });
				} finally {
					settingsChanging = false;
				}
			}
		}

		if (segs.length === 2 && segs[1] === "workspace" && req.method === "GET") {
			return json({
				root: opts.root,
				name: path.basename(opts.root),
				notebooks: await store.listNotebooks(),
			});
		}

		if (segs[1] === "notebooks") {
			if (settingsChanging) return errorResponse("workspace_busy", 409);
			if (segs.length === 2 && req.method === "POST") {
				const body = (await readJson(req)) as { format?: unknown } | null;
				const format = body?.format ?? "notebook";
				if (format !== "notebook" && format !== "deck") return errorResponse("format must be notebook or deck", 400);
				return json(await store.createNotebook(format), 201);
			}
			const id = segs[2];
			if (!id) return errorResponse("missing notebook id", 400);
			if (segs.length === 3) {
				if (req.method === "GET") {
					const nb = await store.loadNotebook(id);
					return nb ? json(nb) : errorResponse("not found", 404);
				}
				if (req.method === "PATCH") {
					if (!(await store.loadNotebook(id))) return errorResponse("not found", 404);
					const body = await readJson(req);
					if (!body || typeof body !== "object" || Array.isArray(body)) {
						return errorResponse("bad request", 400);
					}
					return json(await runner(id).updateMetadata(body as { title?: string; teachingMode?: TeachingMode }));
				}
				if (req.method === "DELETE") {
					if (!(await store.loadNotebook(id))) return errorResponse("not found", 404);
					const r = runner(id);
					if (r.busy) {
						return errorResponse("turn_running", 409);
					}
					r.killAgent();
					runners.delete(id);
					await store.deleteNotebook(id);
					await removeSessionDir(opts.kyoshiDir, id);
					if (SAFE_SEGMENT.test(id)) await rm(path.join(opts.kyoshiDir, "attachments", id), { recursive: true, force: true });
					return new Response(null, { status: 204 });
				}
			}
			if (segs.length === 4 && segs[3] === "prompt" && req.method === "POST") {
				const body = (await readJson(req)) as
					| { text?: unknown; parentId?: unknown; quote?: unknown; attachments?: unknown; slideId?: unknown }
					| null;
				const files = parseUploads(body?.attachments);
				if (typeof files === "string") return errorResponse(files, 400);
				if (files.length > 0 && !SAFE_SEGMENT.test(id)) return errorResponse("bad notebook id", 400);
				const text = body?.text;
				if (typeof text !== "string" || text.length > 20000 || (text.length < 1 && files.length === 0)) {
					return errorResponse("text must be 1-20000 characters", 400);
				}
				const input: Parameters<TurnRunner["startPrompt"]>[0] = { text, files };
				if (body?.parentId !== undefined) {
					if (typeof body.parentId !== "string") return errorResponse("bad parentId", 400);
					input.parentId = body.parentId;
				}
				if (body?.quote !== undefined) {
					const q = body.quote as { cellId?: unknown; text?: unknown } | null;
					if (typeof q?.cellId !== "string" || typeof q?.text !== "string") {
						return errorResponse("bad quote", 400);
					}
					input.quote = { cellId: q.cellId, text: q.text };
				}
				if (body?.slideId !== undefined) {
					if (typeof body.slideId !== "string") return errorResponse("bad slideId", 400);
					input.slideId = body.slideId;
				}
				try {
					return json(await runner(id).startPrompt(input), 202);
				} catch (err) {
					if (err instanceof TurnError) return errorResponse(err.code, err.status);
					throw err;
				}
			}
			if (segs[3] === "agent" && (segs.length === 4 || segs.length === 5)) {
				if (!(await store.loadNotebook(id))) return errorResponse("not found", 404);
				const r = runner(id);
				if (segs.length === 4 && req.method === "GET") return json(await r.agentStatus());
				if (segs.length === 4 && req.method === "PATCH") {
					const body = await readJson(req);
					if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse("bad request", 400);
					return json(await r.updateAgent(body as AgentPatch));
				}
				if (segs.length === 5 && segs[4] === "models" && req.method === "GET") {
					return json({ models: await r.listModels() });
				}
				if (segs.length === 5 && segs[4] === "default" && req.method === "POST") {
					// Promote this notebook's live model and effort to the workspace default.
					const live = await r.agentStatus();
					const next: AgentDefaults = {
						model: live.model ? `${live.model.provider}/${live.model.id}` : null,
						thinking: live.thinking ?? "off",
					};
					await writeAgentDefaults(opts.kyoshiDir, next);
					defaults.model = next.model;
					defaults.thinking = next.thinking;
					for (const other of runners.values()) other.publishAgent();
					return json(await r.agentStatus());
				}
			}
			if (segs.length === 4 && segs[3] === "continue" && req.method === "POST") {
				if (!(await store.loadNotebook(id))) return errorResponse("not found", 404);
				const body = (await readJson(req)) as { slideId?: unknown } | null;
				if (typeof body?.slideId !== "string") return errorResponse("bad slideId", 400);
				try {
					return json(await runner(id).continueDeck(body.slideId), 202);
				} catch (err) {
					if (err instanceof TurnError) return errorResponse(err.code, err.status);
					throw err;
				}
			}
			if (segs.length === 4 && segs[3] === "abort" && req.method === "POST") {
				try {
					await runner(id).abort();
				} catch (err) {
					if (err instanceof TurnError) return errorResponse(err.code, err.status);
					throw err;
				}
				return new Response(null, { status: 204 });
			}
			if (
				segs.length === 6 &&
				segs[3] === "cells" &&
				segs[5] === "response" &&
				req.method === "POST"
			) {
				const cellId = segs[4];
				const body = await readJson(req);
				if (!body || typeof body !== "object") return errorResponse("bad request", 400);
				try {
					return json(await runner(id).answer(cellId, body as never));
				} catch (err) {
					if (err instanceof TurnError) return errorResponse(err.code, err.status);
					throw err;
				}
			}
			if (segs.length === 4 && segs[3] === "events" && req.method === "GET") {
				const r = runner(id);
				return sseResponse(r);
			}
		}

		// Learner attachments: `/api/attachments/<notebookId>/<file>`, the cell's stored `path`.
		if (segs.length === 4 && segs[1] === "attachments" && req.method === "GET") {
			const [, , nb, file] = segs;
			if (!SAFE_SEGMENT.test(nb!) || !SAFE_ATTACHMENT.test(file!)) return errorResponse("not found", 404);
			const blob = Bun.file(path.join(opts.kyoshiDir, "attachments", nb!, file!));
			if (!(await blob.exists())) return errorResponse("not found", 404);
			return sourceResponse(blob, file!, true);
		}

		if (segs.length === 2 && segs[1] === "sources") {
			if (req.method === "GET") return json(await listSources(opts.root));
		}
		if (segs.length === 3 && segs[1] === "sources" && segs[2] === "raw" && req.method === "GET") {
			const p = url.searchParams.get("path");
			if (!p) return errorResponse("missing path", 400);
			const file = await openSource(opts.root, p);
			if (!file) return errorResponse("not found", 404);
			return sourceResponse(file, p);
		}
		if (url.pathname.startsWith("/api/sources/assets/") && req.method === "GET") {
			let p: string;
			try {
				p = decodeURIComponent(url.pathname.slice("/api/sources/assets/".length));
			} catch {
				return errorResponse("not found", 404);
			}
			if (!SOURCE_ASSET_TYPES[path.extname(p).toLowerCase()]) return errorResponse("not found", 404);
			const file = await openSource(opts.root, p);
			if (!file) return errorResponse("not found", 404);
			return sourceResponse(file, p, true);
		}

		return errorResponse("not found", 404);
	}

	function sseResponse(r: TurnRunner): Response {
		const encoder = new TextEncoder();
		let unsub: (() => void) | null = null;
		let ping: ReturnType<typeof setInterval> | undefined;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const send = (ev: ServerEvent) => {
					try {
						controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
					} catch {
						/* closed */
					}
				};
				send({ type: "snapshot", notebook: r.notebook });
				unsub = r.subscribe(send);
				ping = setInterval(() => {
					try {
						controller.enqueue(encoder.encode(": ping\n\n"));
					} catch {
						/* closed */
					}
				}, 15000);
			},
			cancel() {
				if (unsub) {
					unsub();
					unsub = null;
				}
				clearInterval(ping);
				ping = undefined;
			},
		});
		return new Response(stream, {
			headers: {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
			},
		});
	}

	async function staticResponse(pathname: string): Promise<Response> {
		const rel = decodeURIComponent(pathname).replace(/^\/+/, "");
		if (rel) {
			const candidate = path.join(WEB_ROOT, rel);
			if (!candidate.startsWith(WEB_ROOT)) return errorResponse("forbidden", 403);
			const file = Bun.file(candidate);
			if (await file.exists()) return new Response(file);
		}
		const index = Bun.file(path.join(WEB_ROOT, "index.html"));
		if (!(await index.exists())) {
			return errorResponse("Web build missing: run bun run build:web", 500);
		}
		return new Response(index);
	}

	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: opts.port ?? opts.config.port,
		idleTimeout: 0,
		fetch: async (req) => {
			const url = new URL(req.url);
			const hostHeader = req.headers.get("host") ?? "";
			if (!hostAllowed(hostHeader)) return errorResponse("forbidden host", 403);
			if (req.method !== "GET") {
				const origin = req.headers.get("origin");
				if (!origin || !originAllowed(origin, hostHeader)) return errorResponse("forbidden origin", 403);
			}
			try {
				return await handle(req, url);
			} catch (err) {
				if (err instanceof TurnError) return errorResponse(err.code, err.status);
				console.error("request failed:", err);
				return errorResponse("internal error", 500);
			}
		},
	});

	const shutdown = (): void => {
		for (const r of runners.values()) r.killAgent();
		runners.clear();
		server.stop(true);
	};

	return { server, port: server.port ?? opts.port ?? opts.config.port, runner, shutdown };
}
