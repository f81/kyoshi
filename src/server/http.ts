import { readFileSync } from "node:fs";
import path from "node:path";
import type { Notebook, ServerEvent } from "../shared/types.ts";
import { NotebookStore, removeSessionDir } from "./store.ts";
import { listSources, openSource } from "./sources.ts";
import { TurnError, TurnRunner } from "./turns.ts";

const WEB_ROOT = new URL("../../dist/web", import.meta.url).pathname;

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
	config: { model: string | null; thinking: string; port: number };
	port?: number;
	ompBin: string;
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

	const runner = (id: string): TurnRunner => {
		let r = runners.get(id);
		if (!r) {
			let notebook: Notebook;
			try {
				notebook = JSON.parse(readFileSync(path.join(opts.kyoshiDir, "notebooks", `${id}.json`), "utf8")) as Notebook;
			} catch {
				const now = new Date().toISOString();
				notebook = {
					id,
					title: "Untitled notebook",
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
				ompBin: opts.ompBin,
				model: opts.config.model,
				thinking: opts.config.thinking,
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

		if (segs.length === 2 && segs[1] === "workspace" && req.method === "GET") {
			return json({
				root: opts.root,
				name: path.basename(opts.root),
				notebooks: await store.listNotebooks(),
			});
		}

		if (segs[1] === "notebooks") {
			if (segs.length === 2 && req.method === "POST") {
				return json(await store.createNotebook(), 201);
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
					const body = (await readJson(req)) as { title?: unknown } | null;
					const title = body?.title;
					if (typeof title !== "string" || title.length < 1 || title.length > 120) {
						return errorResponse("title must be 1-120 characters", 400);
					}
					return json(await runner(id).setTitle(title));
				}
				if (req.method === "DELETE") {
					if (!(await store.loadNotebook(id))) return errorResponse("not found", 404);
					const r = runner(id);
					if (r.busy) {
						return errorResponse("turn_running", 409);
					}
					r.killOmp();
					runners.delete(id);
					await store.deleteNotebook(id);
					await removeSessionDir(opts.kyoshiDir, id);
					return new Response(null, { status: 204 });
				}
			}
			if (segs.length === 4 && segs[3] === "prompt" && req.method === "POST") {
				const body = (await readJson(req)) as
					| { text?: unknown; parentId?: unknown; quote?: unknown }
					| null;
				const text = body?.text;
				if (typeof text !== "string" || text.length < 1 || text.length > 20000) {
					return errorResponse("text must be 1-20000 characters", 400);
				}
				const input: { text: string; parentId?: string; quote?: { cellId: string; text: string } } = {
					text,
				};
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
				try {
					return json(await runner(id).startPrompt(input), 202);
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

		if (segs.length === 2 && segs[1] === "sources") {
			if (req.method === "GET") return json(await listSources(opts.root));
		}
		if (segs.length === 3 && segs[1] === "sources" && segs[2] === "raw" && req.method === "GET") {
			const p = url.searchParams.get("path");
			if (!p) return errorResponse("missing path", 400);
			const file = await openSource(opts.root, p);
			if (!file) return errorResponse("not found", 404);
			return new Response(file);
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
		for (const r of runners.values()) r.killOmp();
		runners.clear();
		server.stop(true);
	};

	return { server, port: server.port ?? opts.port ?? opts.config.port, runner, shutdown };
}
