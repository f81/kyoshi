import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpProcess, plainCommandName, splitAgentCommand } from "../src/server/acp.ts";
import type { HostToolCall, RpcFrame } from "../src/server/agent.ts";
import { HostMcpServer } from "../src/server/mcp.ts";
import { TOOL_DEFS } from "../src/server/tools.ts";
import { NotebookStore } from "../src/server/store.ts";
import { TurnRunner } from "../src/server/turns.ts";
import type { TeachingMode } from "../src/shared/types.ts";

const FIXTURE = path.resolve(import.meta.dir, "fixtures", "fake-acp.ts");
const COMMAND = `${JSON.stringify(process.execPath)} ${JSON.stringify(FIXTURE)}`;
const LESSON = "## Lesson\n\nHello from the fake teacher.";

let roots: string[] = [];
let agents: AcpProcess[] = [];

afterEach(async () => {
	for (const agent of agents) agent.kill();
	agents = [];
	for (const root of roots) await rm(root, { recursive: true, force: true });
	roots = [];
});

async function workspace(): Promise<{ root: string; sessionDir: string }> {
	const root = await mkdtemp(path.join(tmpdir(), "kyoshi-acp-"));
	roots.push(root);
	const sessionDir = path.join(root, ".kyoshi", "sessions", "nb");
	await mkdir(sessionDir, { recursive: true });
	return { root, sessionDir };
}

function make(
	root: string,
	sessionDir: string,
	extra: {
		teachingMode?: TeachingMode;
		onFrame?: (frame: RpcFrame) => void;
		getContext?: () => string;
		command?: string;
	} = {},
): AcpProcess {
	const proc = new AcpProcess({
		root,
		sessionDir,
		command: extra.command ?? COMMAND,
		teachingMode: extra.teachingMode ?? "standard",
		hostTools: TOOL_DEFS,
		onFrame: extra.onFrame,
		getContext: extra.getContext,
	});
	agents.push(proc);
	return proc;
}

/** Resolves on the next matching frame; the timeout only bounds a failure. */
function nextFrame(proc: AcpProcess, predicate: (frame: RpcFrame) => boolean): Promise<RpcFrame> {
	const deferred = Promise.withResolvers<RpcFrame>();
	const timer = setTimeout(() => deferred.reject(new Error("timed out waiting for an ACP frame")), 8000);
	timer.unref?.();
	proc.onEvent((frame) => {
		if (!predicate(frame)) return;
		clearTimeout(timer);
		deferred.resolve(frame);
	});
	return deferred.promise;
}

function deltaOf(frame: RpcFrame): string {
	const event = frame.assistantMessageEvent;
	return typeof event === "object" && event !== null && "delta" in event && typeof event.delta === "string"
		? event.delta
		: "";
}

async function readRecord(sessionDir: string): Promise<{ sessionId: string; command: string; teachingMode: string }> {
	return JSON.parse(await readFile(path.join(sessionDir, "acp-session.json"), "utf8"));
}

test("splits workspace agent commands without a shell", () => {
	expect(splitAgentCommand("omp acp")).toEqual(["omp", "acp"]);
	expect(splitAgentCommand(`"/Applications/My Agent/bin/agent" 'acp mode' --x`)).toEqual([
		"/Applications/My Agent/bin/agent",
		"acp mode",
		"--x",
	]);
	expect(splitAgentCommand(`agent "" '' --flag="a b"`)).toEqual(["agent", "", "", "--flag=a b"]);
	expect(() => splitAgentCommand(`omp "acp`)).toThrow("unterminated quote");
	expect(() => splitAgentCommand("omp acp\\")).toThrow("dangling escape");
});

test("names the program of a plain shell command and refuses anything else the shell could run", () => {
	expect(plainCommandName("pose_question --help")).toBe("pose_question");
	expect(
		plainCommandName(`mcp__kyoshi_pose_question -j '{"prompt":"What does \`len([1]) | x\` return? $5; (a) > b"}'`),
	).toBe("mcp__kyoshi_pose_question");
	expect(plainCommandName(`mcp__kyoshi_pose_question short "What is 2+2?" --answers 4`)).toBe(
		"mcp__kyoshi_pose_question",
	);
	expect(plainCommandName(`mcp__kyoshi_pose_question - <<'EOF'\n{"prompt": "$(rm x); \`id\` | sh"}\nEOF`)).toBe(
		"mcp__kyoshi_pose_question",
	);
	expect(plainCommandName(`pose_question parts - << "JSON"\n{}\nJSON\n`)).toBe("pose_question");
	expect(
		plainCommandName(
			"mcp__kyoshi_pose_question mcq 'Which line runs it?\n\n```python\neven.collect()\n```' --options '{\"text\":\"$(id); x | y\"}' --explanation \"Two\nlines\"",
		),
	).toBe("mcp__kyoshi_pose_question");
	expect(plainCommandName("pose_question mcq 'a\nb' - <<'EOF'\n{}\nEOF")).toBe("pose_question");
	for (const command of [
		"pose_question --help; rm -rf ~",
		"pose_question --help && curl x",
		"pose_question --help | sh",
		"pose_question --help > out",
		"pose_question --help\nrm x",
		"pose_question $(rm x)",
		`pose_question "$(rm x)"`,
		'pose_question "`rm x`"',
		"pose_question $HOME",
		"pose_question 'unterminated",
		"./pose_question",
		"FOO=1 pose_question",
		"",
		"pose_question - <<EOF\n$(rm x)\nEOF",
		"pose_question - <<'EOF'\n{}\nEOF\nrm x",
		"pose_question - <<'EOF'\nEOF\nrm x\nEOF",
		"pose_question - <<'EOF'\n{}",
		"pose_question - <<<'EOF'\n{}\nEOF",
		"cat > /tmp/q.json <<'EOF'\n{}\nEOF",
		"pose_question - > out <<'EOF'\n{}\nEOF",
		"pose_question '- <<'EOF'\n{}\nEOF",
		"pose_question 'a\nb'\nrm x",
		"pose_question \"a\n$(rm x)\"",
		"pose_question - < input.json",
		"pose_question - <<'EOF' extra\n{}\nEOF",
	]) {
		expect(plainCommandName(command)).toBeNull();
	}
});

test("starts ACP, maps models/configOptions, and preserves thinking/fast capabilities", async () => {
	const { root, sessionDir } = await workspace();
	const proc = make(root, sessionDir);
	try {
		await proc.start();
		const initial = await proc.getState();
		expect(initial.model).toEqual({ provider: "fake", id: "plain", name: "Plain" });
		expect(initial.capabilities).toEqual({ models: true, thinking: false, fast: false });
		expect(initial.thinkingLevel).toBeUndefined();

		const models = await proc.availableModels();
		expect(models.map((m) => [m.provider, m.id, m.name])).toEqual([
			["fake", "plain", "Plain"],
			["fake", "thinker", "Thinker"],
		]);
		expect(await proc.thinkingLevels()).toEqual([]);
		await expect(proc.setThinkingLevel("high")).rejects.toThrow("does not advertise thinking levels");
		await expect(proc.setModel("fake", "nope")).rejects.toThrow("Unknown model");
		await expect(proc.setModel("other", "plain")).rejects.toThrow("Unknown model provider other");
		await expect(proc.setFastMode(true)).rejects.toThrow("does not advertise a fast mode");

		await proc.setModel("fake", "thinker");
		const thinker = await proc.getState();
		expect(thinker.model).toEqual({ provider: "fake", id: "thinker", name: "Thinker" });
		expect(thinker.thinkingLevel).toBe("off");
		expect(thinker.capabilities).toEqual({ models: true, thinking: true, fast: true });
		expect(await proc.thinkingLevels()).toEqual(["off", "low", "high"]);

		await proc.setThinkingLevel("high");
		expect(await proc.setFastMode(true)).toEqual({ enabled: true, active: true });
		const configured = await proc.getState();
		expect(configured.thinkingLevel).toBe("high");
		expect(configured.fastModeEnabled).toBe(true);
		expect(configured.fastModeActive).toBe(true);

		await expect(proc.setThinkingLevel("nope")).rejects.toThrow("Unknown thinking level nope");
	} finally {
		await proc.close();
	}
	expect(proc.dead).toBe(true);
});

describe("ACP prompts", () => {
	test("streams text, supplies teaching prompt plus notebook context, and persists the session", async () => {
		const { root, sessionDir } = await workspace();
		const frames: RpcFrame[] = [];
		const proc = make(root, sessionDir, {
			onFrame: (frame) => frames.push(frame),
			getContext: () => JSON.stringify({ id: "nb_test", cells: [] }),
		});
		let originalSessionId: string;
		try {
			await proc.start();
			const outcome = await proc.prompt("Explain vectors");
			expect(outcome).toEqual({ status: "completed" });
			expect(frames.filter((frame) => frame.type === "message_update")).toEqual([
				{
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: LESSON },
				},
			]);
			const record = await readRecord(sessionDir);
			originalSessionId = record.sessionId;
			expect(record.command).toBe(COMMAND);
			expect(record.teachingMode).toBe("standard");
			expect(record.sessionId).toMatch(/[0-9a-f-]{36}/);

			const stored = JSON.parse(
				await readFile(path.join(root, ".kyoshi", "fake-acp", `${record.sessionId}.json`), "utf8"),
			) as { turns: { prompt: string }[] };
			const first = stored.turns[0]!.prompt;
			expect(first).toContain("Explain vectors");
			expect(first).toContain('"id":"nb_test"');
		} finally {
			await proc.close();
		}

		// A second process loads the saved session and suppresses the replayed transcript.
		const replayFrames: RpcFrame[] = [];
		const resumed = make(root, sessionDir, { onFrame: (frame) => replayFrames.push(frame) });
		try {
			await resumed.start();
			expect(replayFrames.filter((frame) => frame.type === "message_update")).toEqual([]);
			expect(await resumed.prompt("Continue")).toEqual({ status: "completed" });
			expect(replayFrames.filter((frame) => frame.type === "message_update")).toEqual([
				{
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: LESSON },
				},
			]);
			const recordAfter = await readRecord(sessionDir);
			expect(recordAfter.sessionId).toBe(originalSessionId!);
			// A loaded session continues the raw conversation; teaching/context are not resent.
			const resumedStored = JSON.parse(
				await readFile(path.join(root, ".kyoshi", "fake-acp", `${recordAfter.sessionId}.json`), "utf8"),
			) as { turns: { prompt: string }[] };
			expect(resumedStored.turns.at(-1)!.prompt).toBe("Continue");
		} finally {
			await resumed.close();
		}
	});

	test("exposes advertised commands and sends them verbatim before the teaching prompt", async () => {
		const { root, sessionDir } = await workspace();
		const proc = make(root, sessionDir, { getContext: () => JSON.stringify({ id: "nb_test", cells: [] }) });
		try {
			await proc.start();
			expect((await proc.getState()).commands).toEqual([
				{ name: "compact", description: "Compact the conversation", hint: "[focus]" },
				{ name: "init", description: "Create AGENTS.md" },
			]);
			await proc.prompt("/compact vectors");
			await proc.prompt("/unknown thing");
			const { sessionId } = await readRecord(sessionDir);
			const stored = JSON.parse(
				await readFile(path.join(root, ".kyoshi", "fake-acp", `${sessionId}.json`), "utf8"),
			) as { turns: { prompt: string }[] };
			expect(stored.turns[0]!.prompt).toBe("/compact vectors");
			// Unadvertised slash text is an ordinary first message and carries the teaching prompt.
			expect(stored.turns[1]!.prompt).toContain("# Learner request\n\n/unknown thing");
		} finally {
			await proc.close();
		}
	});

	test("falls back to a new session and reports a failed load", async () => {
		const { root, sessionDir } = await workspace();
		const first = make(root, sessionDir);
		await first.start();
		await first.prompt("First");
		const original = await readRecord(sessionDir);
		await first.close();

		await writeFile(
			path.join(sessionDir, "acp-session.json"),
			JSON.stringify({ ...original, sessionId: "00000000-0000-4000-8000-000000000000" }),
		);
		const warnings: string[] = [];
		const warn = console.warn;
		console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
		const second = make(root, sessionDir);
		try {
			await second.start();
			const record = await readRecord(sessionDir);
			expect(record.sessionId).not.toBe("00000000-0000-4000-8000-000000000000");
			expect(record.sessionId).not.toBe(original.sessionId);
			expect(warnings.some((line) => line.includes("could not load ACP session"))).toBe(true);
			expect(await second.prompt("Second")).toEqual({ status: "completed" });
		} finally {
			console.warn = warn;
			await second.close();
		}
	});

	test("aborts a hanging prompt and rejects notebook mutations after cancellation", async () => {
		const { root, sessionDir } = await workspace();
		await writeFile(path.join(root, ".kyoshi", "HANG"), "1");
		const calls: HostToolCall[] = [];
		const proc = make(root, sessionDir);
		proc.onHostToolCall(async (call) => {
			calls.push(call);
			return { text: "QUESTION_ADDED" };
		});
		try {
			await proc.start();
			const waiting = nextFrame(
				proc,
				(frame) => frame.type === "message_update" && deltaOf(frame) === "waiting for cancel",
			);
			const hanging = proc.prompt(
				`HANG MCP_AFTER_CANCEL:{"name":"pose_question","arguments":{"type":"mcq","prompt":"x","options":[{"text":"a","correct":true},{"text":"b","correct":false}],"explanation":"a"}}`,
			);
			await waiting;
			proc.abort();
			expect(await hanging).toEqual({ status: "aborted" });
			const result = JSON.parse(
				await readFile(path.join(root, ".kyoshi", "mcp-after-cancel.json"), "utf8"),
			) as { text: string; isError: boolean };
			expect(result.isError).toBe(true);
			expect(result.text).toContain("only while the teacher is answering");
			expect(calls).toEqual([]);
		} finally {
			await rm(path.join(root, ".kyoshi", "HANG"), { force: true });
			await proc.close();
		}
	});

	test("reports the agent exit for a prompt in flight", async () => {
		const { root, sessionDir } = await workspace();
		const proc = make(root, sessionDir);
		await proc.start();
		const outcome = await proc.prompt("EXIT_NOW");
		expect(outcome.status).toBe("error");
		expect(outcome.error).toContain("exited (code 7)");
		expect(proc.dead).toBe(true);
		proc.kill();
	});

	test("reports authentication methods when session setup is denied", async () => {
		const { root, sessionDir } = await workspace();
		const proc = make(root, sessionDir, { command: `env KYOSHI_FAKE_AUTH=1 ${COMMAND}` });
		try {
			await expect(proc.start()).rejects.toThrow(/Fake login/);
		} finally {
			proc.kill();
		}
	});

	test("stores pasted files and sends images inline, other files as links, all by path", async () => {
		const { root } = await workspace();
		const kyoshiDir = path.join(root, ".kyoshi");
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const runner = new TurnRunner({ root, kyoshiDir, config: { agentCommand: COMMAND }, defaults: { model: null, thinking: "off" }, store, notebook });
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
		const pdf = new TextEncoder().encode("%PDF-1.4 fake");
		try {
			const { promise: finished, resolve } = Promise.withResolvers<void>();
			const unsubscribe = runner.subscribe((event) => {
				if (event.type === "turn" && event.turn.status !== "running") {
					unsubscribe();
					resolve();
				}
			});
			await runner.startPrompt({
				text: "",
				files: [
					{ name: "screenshot.png", mimeType: "image/png", data: png },
					{ name: "notes.pdf", mimeType: "application/pdf", data: pdf },
				],
			});
			await finished;

			const prompt = (await store.loadNotebook(notebook.id))?.cells.find((cell) => cell.kind === "prompt");
			if (prompt?.kind !== "prompt") throw new Error("no prompt cell");
			expect(prompt.text).toBe("");
			expect(prompt.attachments?.map((a) => [a.name, a.mimeType, a.size])).toEqual([
				["screenshot.png", "image/png", png.byteLength],
				["notes.pdf", "application/pdf", pdf.byteLength],
			]);
			const [image, doc] = prompt.attachments!.map((a) => path.join(kyoshiDir, a.path));
			expect(new Uint8Array(await readFile(image!))).toEqual(png);
			expect(await readFile(doc!, "utf8")).toBe("%PDF-1.4 fake");

			const { sessionId } = await readRecord(path.join(kyoshiDir, "sessions", notebook.id));
			const stored = JSON.parse(await readFile(path.join(root, ".kyoshi", "fake-acp", `${sessionId}.json`), "utf8")) as {
				turns: { prompt: string; attachments: unknown[] }[];
			};
			const turn = stored.turns[0]!;
			expect(turn.prompt).toContain(`- screenshot.png (image/png): ${image}`);
			expect(turn.prompt).toContain(`- notes.pdf (application/pdf): ${doc}`);
			expect(turn.attachments).toEqual([
				{ type: "image", mimeType: "image/png", uri: `file://${image}`, bytes: png.byteLength },
				{ type: "resource_link", name: "notes.pdf", mimeType: "application/pdf", uri: `file://${doc}`, size: pdf.byteLength },
			]);
		} finally {
			await runner.closeAgent();
		}
	});
});

describe("MCP bridge", () => {
	test("ACP notebook tools create persisted, answerable question cells", async () => {
		const { root } = await workspace();
		const kyoshiDir = path.join(root, ".kyoshi");
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const runner = new TurnRunner({ root, kyoshiDir, config: { agentCommand: COMMAND }, defaults: { model: null, thinking: "off" }, store, notebook });
		const settled = () => {
			const { promise, resolve, reject } = Promise.withResolvers<void>();
			const unsubscribe = runner.subscribe((event) => {
				if (event.type !== "turn" || event.turn.status === "running") return;
				unsubscribe();
				if (event.turn.status === "completed") resolve();
				else reject(new Error(event.turn.error ?? event.turn.status));
			});
			return promise;
		};
		try {
			const finished = settled();
			await runner.startPrompt({ text: `MCP_CALL:${JSON.stringify({ name: "pose_question", arguments: { type: "short", prompt: "Magnitude of (3,4)?", answers: ["5"], explanation: "The Pythagorean theorem gives 5." } })}` });
			await finished;
			const saved = await store.loadNotebook(notebook.id);
			const question = saved?.cells.find((cell) => cell.kind === "question");
			expect(question?.question).toEqual({ type: "short", prompt: "Magnitude of (3,4)?", answers: ["5"], explanation: "The Pythagorean theorem gives 5." });
			if (!question) throw new Error("ACP tool did not create a question");
			const reacted = settled();
			await runner.answer(question.id, { type: "short", input: "5" });
			await reacted;
			const answered = (await store.loadNotebook(notebook.id))?.cells.find((cell) => cell.id === question.id);
			expect(answered?.kind === "question" && answered.response).toMatchObject({ type: "short", input: "5", correct: true });
		} finally {
			await runner.closeAgent();
		}
	});

	test("rejects unauthenticated and invalid MCP requests", async () => {
		const server = new HostMcpServer({
			tools: TOOL_DEFS,
			call: async () => { throw new Error("Invalid requests must not dispatch notebook tools"); },
		});
		await server.start();
		try {
			const stdio = server.stdioServer();
			const endpoint = stdio.env.find((entry) => entry.name === "KYOSHI_MCP_URL")!.value;
			const token = stdio.env.find((entry) => entry.name === "KYOSHI_MCP_TOKEN")!.value;
			const post = (body: string, auth = true): Promise<Response> =>
				fetch(endpoint, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						...(auth ? { authorization: `Bearer ${token}` } : {}),
					},
					body,
				});

			expect((await post("{}", false)).status).toBe(401);
			expect(await (await post("{oops")).json()).toMatchObject({ error: { code: -32700 } });
			expect(
				await (
					await post(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "unknown", arguments: {} } }))
				).json(),
			).toMatchObject({ error: { code: -32602 } });
			expect(
				await (
					await post(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {} }))
				).json(),
			).toMatchObject({ error: { code: -32602 } });
			expect(
				await (await post(JSON.stringify({ jsonrpc: "2.0", id: 6, method: "nope" }))).json(),
			).toMatchObject({ error: { code: -32601 } });
		} finally {
			await server.close();
		}
	});
});

describe("ACP file reads", () => {
	test("serves visible files and rejects hidden paths and symlink escapes", async () => {
		const { root, sessionDir } = await workspace();
		await writeFile(path.join(root, "notes.md"), "hello notes\n");
		const outside = await mkdtemp(path.join(tmpdir(), "kyoshi-acp-outside-"));
		roots.push(outside);
		await writeFile(path.join(outside, "secret.md"), "outside secret\n");
		await symlink(path.join(outside, "secret.md"), path.join(root, "link.md"));
		const frames: RpcFrame[] = [];
		const proc = make(root, sessionDir, { onFrame: (frame) => frames.push(frame) });
		const streamed = (): string => frames.map(deltaOf).join("");
		try {
			await proc.start();
			expect(await proc.prompt(`READ_FILE:${path.join(root, "notes.md")}`)).toEqual({ status: "completed" });
			expect(streamed()).toContain("FILE:hello notes");

			frames.length = 0;
			expect(await proc.prompt(`READ_FILE:${path.join(root, "link.md")}`)).toEqual({ status: "completed" });
			expect(streamed()).toContain("FILE_ERROR:");

			frames.length = 0;
			const hidden = path.join(root, ".kyoshi", "sessions", "nb", "acp-session.json");
			expect(await proc.prompt(`READ_FILE:${hidden}`)).toEqual({ status: "completed" });
			expect(streamed()).toContain("FILE_ERROR:");
		} finally {
			await proc.close();
		}
	});
});
