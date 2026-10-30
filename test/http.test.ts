import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Cell, Notebook, ServerEvent } from "../src/shared/types.ts";
import type { KyoshiServer } from "../src/server/http.ts";
import { startServer } from "../src/server/http.ts";
import { initWorkspace } from "../src/server/workspace.ts";

let root: string;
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
	await mkdir(path.join(root, ".kyoshi", "notebooks"), { recursive: true });

	const fakeScript = path.resolve(import.meta.dir, "fixtures", "fake-omp.ts");
	const fakeBin = path.join(root, ".kyoshi", "fake-omp.sh");
	await writeFile(fakeBin, `#!/bin/sh\nexec bun "${fakeScript}"\n`);
	await chmod(fakeBin, 0o755);

	server = await startServer({
		root,
		kyoshiDir: path.join(root, ".kyoshi"),
		config: { model: null, thinking: "medium", port: 0 },
		port: 0,
		ompBin: fakeBin,
	});
	turnServer = await startServer({
		root,
		kyoshiDir: path.join(root, ".kyoshi"),
		config: { model: null, thinking: "medium", port: 0 },
		port: 0,
		ompBin: fakeBin,
	});
});

afterAll(async () => {
	server.shutdown();
	turnServer.shutdown();
	await rm(root, { recursive: true, force: true });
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
	const cellId = runner.addQuestion({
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

	const secondCell = runner.addQuestion({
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
