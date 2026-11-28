import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentModel, AgentStatus, Cell, Notebook, NotebookMeta, ServerEvent } from "../src/shared/types.ts";
import type { KyoshiServer } from "../src/server/http.ts";
import { startServer } from "../src/server/http.ts";
import { initWorkspace } from "../src/server/workspace.ts";
import { AgentRegistry } from "../src/server/agent-registry.ts";

let root: string;
let outsideSources: string;
let server: KyoshiServer;
let turnServer: KyoshiServer;

function api(s: KyoshiServer, p: string, init?: RequestInit): Promise<Response> {
	return fetch(`http://127.0.0.1:${s.port}${p}`, {
		...init,
		headers: {
			"content-type": "application/json",
			origin: `http://127.0.0.1:${s.port}`,
			...(init?.headers ?? {}),
		},
	});
}

function rawRequest(port: number, request: string): Promise<string> {
	const { promise, resolve } = Promise.withResolvers<string>();
	let received = "";
	Bun.connect({
		hostname: "127.0.0.1",
		port,
		socket: {
			data(_socket, data) {
				received += new TextDecoder().decode(data);
				if (received.includes("\r\n\r\n") && received.length > 40) resolve(received);
			},
			close() {
				resolve(received);
			},
			error(_socket, err) {
				resolve(received || String(err));
			},
		},
	}).then((socket) => {
		// No end(): a half-close makes Bun.serve drop the connection before responding.
		socket.write(request);
	}, resolve);
	return promise;
}

// Integration test against a live SSE stream: a real wall-clock cap is the only way to bound a
// stream that would otherwise hang the suite forever.
async function readSseUntil(
	res: Response,
	predicate: (ev: ServerEvent) => boolean,
): Promise<ServerEvent[]> {
	const seen: ServerEvent[] = [];
	const reader = res.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const timeout = setTimeout(() => {
		reader.cancel().catch(() => {});
	}, 10000);
	try {
		for (;;) {
			if (seen.some(predicate)) return seen;
			const { done, value } = await reader.read();
			if (done) throw new Error(`SSE closed; saw: ${JSON.stringify(seen)}`);
			buffer += decoder.decode(value, { stream: true });
			let nl: number;
			while ((nl = buffer.indexOf("\n\n")) !== -1) {
				const block = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 2);
				if (!block.startsWith("data: ")) continue;
				seen.push(JSON.parse(block.slice(6)) as ServerEvent);
			}
		}
	} finally {
		clearTimeout(timeout);
		reader.cancel().catch(() => {});
	}
}

async function waitTurnIdle(s: KyoshiServer, id: string): Promise<Notebook> {
	for (let i = 0; i < 100; i++) {
		const res = await api(s, `/api/notebooks/${id}`);
		const nb = (await res.json()) as Notebook;
		if (!Object.values(nb.turns).some((t) => t.status === "running")) return nb;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("turn never finished");
}

beforeAll(async () => {
	root = await mkdtemp(path.join(tmpdir(), "kyoshi-http-"));
	await initWorkspace(root);
	await writeFile(path.join(root, "notes.md"), "# Notes\n\nSome course material.\n");
	outsideSources = await mkdtemp(path.join(tmpdir(), "kyoshi-outside-sources-"));
	await writeFile(path.join(outsideSources, "secret.css"), "body { color: red; }");
	await mkdir(path.join(root, "preview", "styles"), { recursive: true });
	await mkdir(path.join(root, "preview", "images"), { recursive: true });
	await mkdir(path.join(root, "preview", "fonts"), { recursive: true });
	await mkdir(path.join(root, "preview", ".private"), { recursive: true });
	await writeFile(path.join(root, "preview", "index.html"), '<html><head><style>body { color: blue; }</style></head><body><script>fetch("/api/workspace")</script><form action="/api/notebooks"></form></body></html>');
	await writeFile(path.join(root, "preview", "styles", "course.css"), '@font-face { font-family: Course; src: url("../fonts/course.woff2"); } body { background: url("../images/diagram.svg"); }');
	await writeFile(path.join(root, "preview", "images", "diagram.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>');
	await writeFile(path.join(root, "preview", "fonts", "course.woff2"), new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
	await writeFile(path.join(root, "preview", ".private", "secret.css"), "body { color: red; }");
	await writeFile(path.join(root, "preview", "space # %.css"), "body { color: green; }");
	await writeFile(path.join(root, "preview", "handout.pdf"), "%PDF-1.4\n%%EOF\n");
	await symlink(outsideSources, path.join(root, "preview", "escape"));
	await mkdir(path.join(root, ".kyoshi", "notebooks"), { recursive: true });

	const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.resolve(import.meta.dir, "fixtures", "fake-acp.ts"))}`;

	server = await startServer({
		root,
		kyoshiDir: path.join(root, ".kyoshi"),
		config: { agentCommand: command, model: null, thinking: "medium", port: 0 },
		port: 0,
	});
	turnServer = await startServer({
		root,
		kyoshiDir: path.join(root, ".kyoshi"),
		config: { agentCommand: command, model: null, thinking: "medium", port: 0 },
		port: 0,
	});
});

afterAll(async () => {
	server.shutdown();
	turnServer.shutdown();
	await rm(root, { recursive: true, force: true });
	await rm(outsideSources, { recursive: true, force: true });
});

test("rejects bad Host header with 403", async () => {
	const raw = await rawRequest(
		server.port,
		`GET /api/workspace HTTP/1.1\r\nHost: evil.example.com\r\nConnection: close\r\n\r\n`,
	);
	expect(raw).toContain("403");
});

test("rejects POST with foreign Origin with 403", async () => {
	const res = await fetch(`http://127.0.0.1:${server.port}/api/notebooks`, {
		method: "POST",
		headers: { origin: "http://evil.example.com" },
	});
	expect(res.status).toBe(403);
	expect(((await res.json()) as { error: string }).error).toBeTruthy();
});

test("GET /api/workspace returns root, name and notebooks", async () => {
	const res = await api(server, "/api/workspace");
	expect(res.status).toBe(200);
	const body = (await res.json()) as { root: string; name: string; notebooks: unknown[] };
	expect(body.root).toBe(root);
	expect(body.name).toBe(path.basename(root));
	expect(body.notebooks).toEqual([]);
});

test("notebook CRUD: create, get, patch, patch-invalid, get-missing", async () => {
	const createRes = await api(server, "/api/notebooks", { method: "POST" });
	expect(createRes.status).toBe(201);
	const nb = (await createRes.json()) as Notebook;
	expect(nb.title).toBe("Untitled notebook");
	expect(nb.teachingMode).toBe("standard");
	expect(nb.cells).toEqual([]);

	const getRes = await api(server, `/api/notebooks/${nb.id}`);
	expect(getRes.status).toBe(200);
	expect(((await getRes.json()) as Notebook).id).toBe(nb.id);

	const badPatch = await api(server, `/api/notebooks/${nb.id}`, {
		method: "PATCH",
		body: JSON.stringify({ title: "" }),
	});
	expect(badPatch.status).toBe(400);

	const tooLong = await api(server, `/api/notebooks/${nb.id}`, {
		method: "PATCH",
		body: JSON.stringify({ title: "x".repeat(121) }),
	});
	expect(tooLong.status).toBe(400);

	const patchRes = await api(server, `/api/notebooks/${nb.id}`, {
		method: "PATCH",
		body: JSON.stringify({ title: "Week 3 review" }),
	});
	expect(patchRes.status).toBe(200);
	const meta = (await patchRes.json()) as { title: string };
	expect(meta.title).toBe("Week 3 review");

	const missing = await api(server, "/api/notebooks/nb_missing");
	expect(missing.status).toBe(404);
});

test("decks are created by format; Continue is for decks only", async () => {
	const deckRes = await api(server, "/api/notebooks", { method: "POST", body: JSON.stringify({ format: "deck" }) });
	expect(deckRes.status).toBe(201);
	const deck = (await deckRes.json()) as Notebook;
	expect(deck.format).toBe("deck");
	const listed = (await (await api(server, "/api/workspace")).json()) as { notebooks: NotebookMeta[] };
	expect(listed.notebooks.find((n) => n.id === deck.id)?.format).toBe("deck");

	const bad = await api(server, "/api/notebooks", { method: "POST", body: JSON.stringify({ format: "slides" }) });
	expect(bad.status).toBe(400);
	const plain = (await (await api(server, "/api/notebooks", { method: "POST" })).json()) as Notebook;
	expect(plain.format).toBe("notebook");

	const notDeck = await api(server, `/api/notebooks/${plain.id}/continue`, { method: "POST", body: JSON.stringify({ slideId: "c_x" }) });
	expect(notDeck.status).toBe(400);
	const unknownSlide = await api(server, `/api/notebooks/${deck.id}/continue`, { method: "POST", body: JSON.stringify({ slideId: "c_x" }) });
	expect(unknownSlide.status).toBe(400);
	const noSlide = await api(server, `/api/notebooks/${deck.id}/continue`, { method: "POST", body: JSON.stringify({}) });
	expect(noSlide.status).toBe(400);
});

test("teaching mode PATCH persists, publishes metadata, and validates atomically", async () => {
	const created = await api(server, "/api/notebooks", { method: "POST" });
	const notebook = (await created.json()) as Notebook;
	const url = `/api/notebooks/${notebook.id}`;
	const stream = await api(server, `${url}/events`);
	const patched = await api(server, url, { method: "PATCH", body: JSON.stringify({ teachingMode: "adhd" }) });
	expect(patched.status).toBe(200);
	const meta = (await patched.json()) as NotebookMeta;
	expect(meta.teachingMode).toBe("adhd");
	expect(meta.title).toBe(notebook.title);
	const events = await readSseUntil(stream, (event) => event.type === "meta");
	expect(events.find((event) => event.type === "meta")).toEqual({ type: "meta", meta });
	const persisted = (await (await api(server, url)).json()) as Notebook;
	expect(persisted.teachingMode).toBe("adhd");
	const workspace = (await (await api(server, "/api/workspace")).json()) as { notebooks: NotebookMeta[] };
	expect(workspace.notebooks.find((entry) => entry.id === notebook.id)?.teachingMode).toBe("adhd");

	for (const patch of [
		{}, null, [], { teachingMode: null }, { teachingMode: true },
		{ teachingMode: "other", title: "Must not rename" },
		{ teachingMode: "standard", title: "" },
		{ teachingMode: "standard", title: 123 },
	]) {
		const response = await api(server, url, { method: "PATCH", body: JSON.stringify(patch) });
		expect(response.status).toBe(400);
		expect((await (await api(server, url)).json()) as Notebook).toEqual(persisted);
		expect(server.runner(notebook.id).notebook).toEqual(persisted);
	}
	const restored = await api(server, url, {
		method: "PATCH", body: JSON.stringify({ teachingMode: "standard", title: "Renamed" }),
	});
	expect(restored.status).toBe(200);
	expect((await restored.json()) as NotebookMeta).toMatchObject({ teachingMode: "standard", title: "Renamed" });
	expect((await (await api(server, url)).json()) as Notebook).toMatchObject({ teachingMode: "standard", title: "Renamed" });
});

test("legacy notebooks expose standard mode consistently in GET, listing, and SSE", async () => {
	const created = await api(server, "/api/notebooks", { method: "POST" });
	const notebook = (await created.json()) as Notebook;
	const { teachingMode: _mode, ...legacy } = notebook;
	await writeFile(path.join(root, ".kyoshi", "notebooks", `${notebook.id}.json`), JSON.stringify(legacy));
	const url = `/api/notebooks/${notebook.id}`;
	expect((await (await api(server, url)).json()) as Notebook).toMatchObject({ teachingMode: "standard" });
	const workspace = (await (await api(server, "/api/workspace")).json()) as { notebooks: NotebookMeta[] };
	expect(workspace.notebooks.find((entry) => entry.id === notebook.id)?.teachingMode).toBe("standard");
	const stream = await api(server, `${url}/events`);
	const events = await readSseUntil(stream, (event) => event.type === "snapshot");
	const snapshot = events[0];
	expect(snapshot?.type === "snapshot" && snapshot.notebook.teachingMode).toBe("standard");
	const rename = await api(server, url, { method: "PATCH", body: JSON.stringify({ title: "Legacy title" }) });
	expect((await rename.json()) as NotebookMeta).toMatchObject({ title: "Legacy title", teachingMode: "standard" });
});

test("unknown /api path returns 404", async () => {
	const res = await api(server, "/api/nope");
	expect(res.status).toBe(404);
});

test("sources list and raw read", async () => {
	const list = await api(server, "/api/sources");
	expect(list.status).toBe(200);
	const body = (await list.json()) as { files: { path: string }[] };
	expect(body.files.some((f) => f.path === "notes.md")).toBe(true);

	const raw = await api(server, "/api/sources/raw?path=notes.md");
	expect(raw.status).toBe(200);
	expect(await raw.text()).toContain("course material");

	const escape = await api(server, "/api/sources/raw?path=../secrets.txt");
	expect(escape.status).toBe(404);
});

test("raw HTML cannot become an application-origin document and SVG is sandboxed", async () => {
	const html = await api(server, "/api/sources/raw?path=preview/index.html");
	expect(html.status).toBe(200);
	expect(html.headers.get("content-type")).toBe("text/plain; charset=utf-8");
	expect(html.headers.get("content-disposition")).toBe("attachment");
	expect(await html.text()).toContain('<script>fetch("/api/workspace")</script>');
	for (const source of ["preview/index.html", "preview/images/diagram.svg"]) {
		const response = await api(server, `/api/sources/raw?path=${encodeURIComponent(source)}`);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		const csp = response.headers.get("content-security-policy")!;
		expect(csp).toContain("sandbox;");
		expect(csp).not.toContain("allow-scripts");
		expect(csp).not.toContain("allow-same-origin");
		expect(csp).toContain("default-src 'none'");
		expect(csp).toContain("form-action 'none'");
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
	}
});

test("raw PDF stays renderable in WebKit's viewer but unframeable cross-origin", async () => {
	const pdf = await api(server, "/api/sources/raw?path=preview/handout.pdf");
	expect(pdf.status).toBe(200);
	expect(pdf.headers.get("content-type")).toBe("application/pdf");
	expect(pdf.headers.get("x-content-type-options")).toBe("nosniff");
	const csp = pdf.headers.get("content-security-policy")!;
	// WebKit renders sandboxed PDF documents as a blank frame.
	expect(csp).not.toContain("sandbox");
	expect(csp).toContain("frame-ancestors 'self'");
});

test("path-shaped assets retain CSS-relative images and opaque-origin fonts", async () => {
	const stylesheet = new URL(`http://127.0.0.1:${server.port}/api/sources/assets/preview/styles/course.css`);
	const css = await fetch(stylesheet);
	expect(css.status).toBe(200);
	expect(css.headers.get("content-type")).toBe("text/css; charset=utf-8");
	expect(await css.text()).toContain('../images/diagram.svg');
	const image = await fetch(new URL("../images/diagram.svg", stylesheet));
	expect(image.status).toBe(200);
	expect(image.headers.get("content-type")).toBe("image/svg+xml");
	expect(image.headers.get("content-security-policy")).toContain("sandbox;");
	const font = await fetch(new URL("../fonts/course.woff2", stylesheet), { headers: { origin: "null" } });
	expect(font.status).toBe(200);
	expect(font.headers.get("content-type")).toBe("font/woff2");
	expect(font.headers.get("access-control-allow-origin")).toBe("*");
	expect(new Uint8Array(await font.arrayBuffer())).toEqual(new Uint8Array([0x77, 0x4f, 0x46, 0x32]));
	const encoded = await api(server, `/api/sources/assets/preview/${encodeURIComponent("space # %.css")}`);
	expect(encoded.status).toBe(200);
	expect(await encoded.text()).toContain("green");
});

test("preview assets cannot expose hidden files, non-assets or symlinks outside the workspace", async () => {
	for (const source of [
		"preview/index.html", "notes.md", "preview/.private/secret.css",
		"preview/escape/secret.css", "preview/%2e%2e%2f.private/secret.css",
		"%2fetc%2fsecret.css", "preview/%ZZ.css",
	]) {
		const response = await api(server, `/api/sources/assets/${source}`);
		expect(response.status).toBe(404);
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
	}
	const rawEscape = await api(server, "/api/sources/raw?path=preview/escape/secret.css");
	expect(rawEscape.status).toBe(404);
	const workspace = await api(server, "/api/workspace");
	expect(workspace.headers.get("access-control-allow-origin")).toBeNull();
});

test("prompt returns 202 turnId and SSE delivers snapshot then turn events", async () => {
	const createRes = await api(server, "/api/notebooks", { method: "POST" });
	const nb = (await createRes.json()) as Notebook;

	const events = await api(server, `/api/notebooks/${nb.id}/events`);
	expect(events.headers.get("content-type")).toContain("text/event-stream");

	const promptRes = await api(server, `/api/notebooks/${nb.id}/prompt`, {
		method: "POST",
		body: JSON.stringify({ text: "Explain eigenvalues" }),
	});
	expect(promptRes.status).toBe(202);
	const { turnId } = (await promptRes.json()) as { turnId: string };
	expect(turnId).toBeTruthy();

	const all = await readSseUntil(events, (ev) => ev.type === "turn");
	const first = all[0];
	expect(first?.type).toBe("snapshot");
	if (first?.type === "snapshot") {
		expect(first.notebook.id).toBe(nb.id);
	}
	expect(all.some((ev) => ev.type === "turn"));

	const final = await waitTurnIdle(server, nb.id);
	const turn = final.turns[turnId]!;
	expect(turn.status).toBe("completed");
	const content = final.cells.find((c) => c.kind === "content");
	expect(content && content.kind === "content" && content.markdown.includes("fake teacher")).toBe(true);
	expect(final.title).toBe("Explain eigenvalues");
});

test("prompt with unknown parent cell returns 400", async () => {
	const createRes = await api(server, "/api/notebooks", { method: "POST" });
	const nb = (await createRes.json()) as Notebook;
	const res = await api(server, `/api/notebooks/${nb.id}/prompt`, {
		method: "POST",
		body: JSON.stringify({ text: "hi", parentId: "c_nope" }),
	});
	expect(res.status).toBe(400);
});

	test("409 while busy, abort 204, delete 409 while busy", async () => {
		const hangMarker = path.join(root, ".kyoshi", "HANG");
		await writeFile(hangMarker, "");
		const createRes = await api(turnServer, "/api/notebooks", { method: "POST" });
	const nb = (await createRes.json()) as Notebook;

	const first = await api(turnServer, `/api/notebooks/${nb.id}/prompt`, {
		method: "POST",
		body: JSON.stringify({ text: "slow question" }),
	});
	expect(first.status).toBe(202);

	const second = await api(turnServer, `/api/notebooks/${nb.id}/prompt`, {
		method: "POST",
		body: JSON.stringify({ text: "another" }),
	});
	expect(second.status).toBe(409);
	expect(((await second.json()) as { error: string }).error).toBe("turn_running");

	const beforeModeChange = structuredClone(turnServer.runner(nb.id).notebook);
	const modeChange = await api(turnServer, `/api/notebooks/${nb.id}`, {
		method: "PATCH", body: JSON.stringify({ teachingMode: "adhd", title: "Do not commit" }),
	});
	expect(modeChange.status).toBe(409);
	expect(await modeChange.json()).toEqual({ error: "turn_running" });
	expect(turnServer.runner(nb.id).notebook).toEqual(beforeModeChange);
	const sameMode = await api(turnServer, `/api/notebooks/${nb.id}`, {
		method: "PATCH", body: JSON.stringify({ teachingMode: "standard", title: "Title still editable" }),
	});
	expect(sameMode.status).toBe(200);
	expect((await sameMode.json()) as NotebookMeta).toMatchObject({ teachingMode: "standard", title: "Title still editable" });

	const del = await api(turnServer, `/api/notebooks/${nb.id}`, { method: "DELETE" });
	expect(del.status).toBe(409);

	const abort = await api(turnServer, `/api/notebooks/${nb.id}/abort`, { method: "POST" });
	expect(abort.status).toBe(204);

	const final = await waitTurnIdle(turnServer, nb.id);
	expect(Object.values(final.turns).every((t) => t.status === "aborted")).toBe(true);

	const delOk = await api(turnServer, `/api/notebooks/${nb.id}`, { method: "DELETE" });
	expect(delOk.status).toBe(204);
	const gone = await api(turnServer, `/api/notebooks/${nb.id}`);
	expect(gone.status).toBe(404);
	await rm(hangMarker);
});

test("mcq answer grading round-trip via runner.addQuestion", async () => {
	const createRes = await api(server, "/api/notebooks", { method: "POST" });
	const nb = (await createRes.json()) as Notebook;
	const runner = server.runner(nb.id);
	runner.verifyQuestion = async () => {};
	const cellId = await runner.addQuestion({
		type: "mcq",
		prompt: "Which is right?",
		options: [
			{ text: "wrong", correct: false },
			{ text: "right", correct: true },
		],
		explanation: "B is right.",
	});

	const right = await api(server, `/api/notebooks/${nb.id}/cells/${cellId}/response`, {
		method: "POST",
		body: JSON.stringify({ type: "mcq", selected: [1] }),
	});
	expect(right.status).toBe(200);
	const cell = (await right.json()) as Cell;
	expect(cell.kind === "question" && cell.response?.type === "mcq").toBe(true);
	if (cell.kind === "question" && cell.response?.type === "mcq") {
		expect(cell.response.correct).toBe(true);
	}

	const again = await api(server, `/api/notebooks/${nb.id}/cells/${cellId}/response`, {
		method: "POST",
		body: JSON.stringify({ type: "mcq", selected: [1] }),
	});
	expect(again.status).toBe(409);

	const secondCell = await runner.addQuestion({
		type: "mcq",
		prompt: "Another",
		options: [
			{ text: "a", correct: true },
			{ text: "b", correct: false },
		],
		explanation: "A.",
	});
	const mismatch = await api(server, `/api/notebooks/${nb.id}/cells/${secondCell}/response`, {
		method: "POST",
		body: JSON.stringify({ type: "short", input: "x" }),
	});
	expect(mismatch.status).toBe(400);

	const unknown = await api(server, `/api/notebooks/${nb.id}/cells/c_nope/response`, {
		method: "POST",
		body: JSON.stringify({ type: "mcq", selected: [0] }),
	});
	expect(unknown.status).toBe(404);
});

test("agent model, effort and fast mode persist across ACP restarts; stale choices are dropped", async () => {
	const nb = (await (await api(server, "/api/notebooks", { method: "POST" })).json()) as Notebook;
	const agentPath = `/api/notebooks/${nb.id}/agent`;

	const models = (await (await api(server, `${agentPath}/models`)).json()) as { models: AgentModel[] };
	expect(models.models).toEqual([
		{ provider: "fake", id: "plain", name: "Plain", efforts: [] },
		{ provider: "fake", id: "thinker", name: "Thinker", efforts: [] },
	]);

	const noEffort = await api(server, agentPath, { method: "PATCH", body: JSON.stringify({ thinking: "high" }) });
	expect(noEffort.status).toBe(400);
	const unknownModel = await api(server, agentPath, {
		method: "PATCH",
		body: JSON.stringify({ model: { provider: "fake", id: "nope" } }),
	});
	expect(unknownModel.status).toBe(400);

	const switched = await api(server, agentPath, {
		method: "PATCH",
		body: JSON.stringify({ model: { provider: "fake", id: "thinker" }, thinking: "high", fast: true }),
	});
	expect(switched.status).toBe(200);
	const prefs = { model: { provider: "fake", id: "thinker" }, thinking: "high", fast: true };
	expect((await switched.json()) as AgentStatus).toMatchObject({ model: { id: "thinker" }, thinking: "high", prefs });

	// A reconnected agent must accept the notebook's saved overrides.
	server.runner(nb.id).killAgent();
	const restarted = (await (await api(server, agentPath)).json()) as AgentStatus;
	expect(restarted).toMatchObject({ model: { id: "thinker" }, thinking: "high", fast: { enabled: true }, prefs });

	// A model that left the catalog must not keep the notebook from starting.
	const runner = server.runner(nb.id);
	runner.notebook.agent = { model: { provider: "fake", id: "removed" }, thinking: "high" };
	runner.killAgent();
	const recovered = (await (await api(server, agentPath)).json()) as AgentStatus;
	expect(recovered.model?.id).toBe("plain");
	expect(recovered.prefs).toEqual({});
	const saved = (await (await api(server, `/api/notebooks/${nb.id}`)).json()) as Notebook;
	expect(saved.agent).toEqual({});
});

test("workspace command changes persist, replace idle agents, and preserve notebook history", async () => {
	const wsRoot = await mkdtemp(path.join(tmpdir(), "kyoshi-agent-settings-"));
	await initWorkspace(wsRoot);
	const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(path.resolve(import.meta.dir, "fixtures", "fake-acp.ts"))}`;
	const local = await startServer({ root: wsRoot, kyoshiDir: path.join(wsRoot, ".kyoshi"), config: { agentCommand: command, model: null, thinking: "off", port: 0 } });
	try {
		const otherSetting = await (await api(server, "/api/workspace/settings")).json();
		const nb = await (await api(local, "/api/notebooks", { method: "POST" })).json() as Notebook;
		await api(local, `/api/notebooks/${nb.id}/prompt`, { method: "POST", body: JSON.stringify({ text: "Explain vectors" }) });
		const before = await waitTurnIdle(local, nb.id);
		const changed = `${command} --alternate`;
		const saved = await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentCommand: changed }) });
		expect(saved.status).toBe(200);
		expect(await saved.json()).toEqual({ agentCommand: changed });
		const config = JSON.parse(await readFile(path.join(wsRoot, ".kyoshi", "config.json"), "utf8"));
		expect(config.agentCommand).toBe(changed);
		expect(config.thinking).toBe("medium");
		const status = await api(local, `/api/notebooks/${nb.id}/agent`);
		expect(status.status).toBe(200);
		const after = await (await api(local, `/api/notebooks/${nb.id}`)).json() as Notebook;
		expect(after.cells).toEqual(before.cells);
		expect(await (await api(server, "/api/workspace/settings")).json()).toEqual(otherSetting);
		for (const agentCommand of ["", " ", 7, null, "bad\u0000command"]) {
			const invalid = await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentCommand }) });
			expect(invalid.status).toBe(400);
		}
		expect(await (await api(local, "/api/workspace/settings")).json()).toEqual({ agentCommand: changed });
		await writeFile(path.join(wsRoot, ".kyoshi", "HANG"), "1");
		local.runner(nb.id).killAgent();
		await api(local, `/api/notebooks/${nb.id}/prompt`, { method: "POST", body: JSON.stringify({ text: "Wait" }) });
		const busy = await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentCommand: command }) });
		expect(busy.status).toBe(409);
		expect(await (await api(local, "/api/workspace/settings")).json()).toEqual({ agentCommand: changed });
		await api(local, `/api/notebooks/${nb.id}/abort`, { method: "POST" });
		await waitTurnIdle(local, nb.id);
	} finally {
		local.shutdown();
		await rm(wsRoot, { recursive: true, force: true });
	}
});

test("a workspace without an agent rejects agent work until one is chosen from the ACP registry", async () => {
	const wsRoot = await mkdtemp(path.join(tmpdir(), "kyoshi-no-agent-"));
	await initWorkspace(wsRoot);
	const fakeAgent = path.resolve(import.meta.dir, "fixtures", "fake-acp.ts");
	const registryServer = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => Response.json({
			agents: [
				{
					id: "fake",
					name: "Fake",
					version: "1.0.0",
					distribution: { binary: { "test-platform": { archive: "https://example.com/unused.zip", cmd: "./bun", args: [fakeAgent] } } },
				},
				{ id: "absent", name: "Absent", version: "1.0.0", distribution: { npx: { package: "absent@1.0.0", bin: "absent" } } },
			],
		}),
	});
	const registry = new AgentRegistry({
		url: `http://127.0.0.1:${registryServer.port}/`,
		which: (command) => (command === "bun" ? process.execPath : null),
		platform: "test-platform",
	});
	const local = await startServer({ root: wsRoot, kyoshiDir: path.join(wsRoot, ".kyoshi"), config: { agentCommand: null, model: null, thinking: "off", port: 0 }, registry });
	try {
		expect(await (await api(local, "/api/workspace/settings")).json()).toEqual({ agentCommand: null });
		const nb = await (await api(local, "/api/notebooks", { method: "POST" })).json() as Notebook;
		const refused = await api(local, `/api/notebooks/${nb.id}/prompt`, { method: "POST", body: JSON.stringify({ text: "Teach me" }) });
		expect(refused.status).toBe(409);
		expect(await refused.json()).toEqual({ error: "agent_not_configured" });
		const untouched = await (await api(local, `/api/notebooks/${nb.id}`)).json() as Notebook;
		expect(untouched.cells).toEqual([]);
		expect(untouched.turns).toEqual({});
		expect((await api(local, `/api/notebooks/${nb.id}/agent`)).status).toBe(409);

		const listed = await (await api(local, "/api/agents")).json() as { agents: { id: string; command: string | null }[] };
		const expected = `bun ${fakeAgent}`;
		expect(listed.agents.find((agent) => agent.id === "fake")).toMatchObject({ command: expected });
		expect((await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentId: 5 }) })).status).toBe(400);
		expect((await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentId: "nope" }) })).status).toBe(400);
		const absent = await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentId: "absent" }) });
		expect(absent.status).toBe(400);
		expect(await absent.json()).toEqual({ error: "Absent can't run here: absent is not installed." });
		expect(JSON.parse(await readFile(path.join(wsRoot, ".kyoshi", "config.json"), "utf8")).agentCommand).toBeNull();
		const chosen = await api(local, "/api/workspace/settings", { method: "PATCH", body: JSON.stringify({ agentId: "fake" }) });
		expect(await chosen.json()).toEqual({ agentCommand: expected });
		expect(JSON.parse(await readFile(path.join(wsRoot, ".kyoshi", "config.json"), "utf8")).agentCommand).toBe(expected);

		expect((await api(local, `/api/notebooks/${nb.id}/prompt`, { method: "POST", body: JSON.stringify({ text: "Teach me" }) })).status).toBe(202);
		const taught = await waitTurnIdle(local, nb.id);
		expect(taught.cells.some((cell) => cell.kind === "content" && cell.markdown.includes("Hello from the fake teacher."))).toBe(true);
	} finally {
		local.shutdown();
		registryServer.stop(true);
		await rm(wsRoot, { recursive: true, force: true });
	}
});
