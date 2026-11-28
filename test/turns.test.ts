import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HostToolCall, HostToolResult, PromptOutcome, RpcAgentState, RpcFrame, RpcModel } from "../src/server/agent.ts";
import { NotebookStore } from "../src/server/store.ts";
import { hostToolsFor, runHostTool } from "../src/server/tools.ts";
import { TurnError, TurnRunner } from "../src/server/turns.ts";
import type { Question } from "../src/shared/cells/question.ts";
import type { Cell, Notebook, ServerEvent, TeachingMode } from "../src/shared/types.ts";

const NON_EVENT_FRAMES = new Set(["ready", "response", "prompt_result", "host_tool_result"]);

/** Fake agent: replays normalized frames into the runner and records prompt messages. */
class FakeAgent {
	dead = false;
	messages: string[] = [];
	aborted = false;
	private eventListener: ((frame: RpcFrame) => void) | null = null;
	private promptResolve: ((outcome: PromptOutcome) => void) | null = null;
	private playDone = false;

	constructor(
		private frames: RpcFrame[],
		private readonly box: { runner?: TurnRunner },
	) {}

	async start(): Promise<void> {}

	onEvent(fn: (frame: RpcFrame) => void): void {
		this.eventListener = fn;
	}

	onHostToolCall(_fn: (call: HostToolCall) => Promise<HostToolResult>): void {}

	prompt(message: string): Promise<PromptOutcome> {
		this.messages.push(message);
		if (this.playDone) return Promise.resolve({ status: "completed" });
		const pending = Promise.withResolvers<PromptOutcome>();
		this.promptResolve = pending.resolve;
		return pending.promise;
	}

	abort(): void {
		this.aborted = true;
		this.promptResolve?.({ status: "aborted" });
		this.promptResolve = null;
	}

	async close(): Promise<void> {
		this.dead = true;
	}

	kill(): void {
		this.dead = true;
	}

	async getState(): Promise<RpcAgentState> {
		return {};
	}

	async availableModels(): Promise<RpcModel[]> {
		return [];
	}

	async setModel(_provider: string, _modelId: string): Promise<void> {}

	async thinkingLevels(): Promise<string[]> {
		return ["off"];
	}

	async setThinkingLevel(_level: string): Promise<void> {}

	async setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }> {
		return { enabled, active: enabled };
	}

	prepareTurn(frames: RpcFrame[]): void {
		this.frames = frames;
		this.playDone = false;
	}

	/** Feeds every frame in order: host calls go through runHostTool, the rest to onEvent. */
	async play(): Promise<void> {
		for (const frame of this.frames) {
			if (frame.type === "host_tool_call") {
				// Host-tool frames carry exactly the dispatch fields runHostTool needs.
				const call: HostToolCall = frame as unknown as HostToolCall;
				await runHostTool(call, this.box.runner!);
			} else if (frame.type === "prompt_result") {
				this.promptResolve?.({
					status: frame.status === "aborted" ? "aborted" : frame.status === "error" ? "error" : "completed",
					error: typeof frame.error === "string" ? frame.error : undefined,
				});
				this.promptResolve = null;
			} else if (!NON_EVENT_FRAMES.has(frame.type)) {
				this.eventListener?.(frame);
			}
		}
		this.playDone = true;
	}
}

function makeRunner(notebook: Notebook, kyoshiDir: string, frames: RpcFrame[], store = new NotebookStore(kyoshiDir), verifyMcq: NonNullable<ConstructorParameters<typeof TurnRunner>[0]["verifyMcq"]> = async () => ({ ok: true })): {
	runner: TurnRunner;
	box: { runner?: TurnRunner; connection?: FakeAgent; spawnedModes: TeachingMode[] };
} {
	const box: { runner?: TurnRunner; connection?: FakeAgent; spawnedModes: TeachingMode[] } = { spawnedModes: [] };
	const runner = new TurnRunner({
		root: kyoshiDir,
		kyoshiDir,
		config: { agentCommand: "fake-agent acp" },
		defaults: { model: null, thinking: "off" },
		store,
		notebook,
		verifyMcq,
		agentFactory: (_sessionDir, teachingMode) => {
			box.spawnedModes.push(teachingMode);
			box.connection = new FakeAgent(frames, box);
			return box.connection;
		},
	});
	box.runner = runner;
	return { runner, box };
}

/** Resolves when the settled turn has been persisted and broadcast. */
async function awaitTurnEnd(runner: TurnRunner): Promise<void> {
	const settled = Promise.withResolvers<void>();
	const unsubscribe = runner.subscribe((ev) => {
		if (ev.type === "turn" && ev.turn.status !== "running") {
			unsubscribe();
			settled.resolve();
		}
	});
	if (!runner.busy) unsubscribe();
	else await settled.promise;
	// finishTurn flips status before its save; drain the serialized save chain.
	await (runner as unknown as { saveChain: Promise<void> }).saveChain;
}

function pauseNextSave(store: NotebookStore): { entered: Promise<void>; release: () => void } {
	const entered = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	const save = store.saveNotebook.bind(store);
	store.saveNotebook = async (notebook) => {
		store.saveNotebook = save;
		entered.resolve();
		await gate.promise;
		await save(notebook);
	};
	return { entered: entered.promise, release: () => gate.resolve() };
}

function mcqQuestion(name: string): Question {
	return {
		type: "mcq",
		prompt: `Question ${name}`,
		options: [
			{ text: "A", correct: true },
			{ text: "B", correct: false },
		],
		explanation: "because A",
	};
}

const dirs: string[] = [];
async function tempDir(): Promise<string> {
	const dir = (await Bun.$`mktemp -d ${path.join(os.tmpdir(), "kyoshi-turns-XXXXXX")}`.text()).trim();
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (dirs.length > 0) {
		await rm(dirs.pop()!, { recursive: true, force: true });
	}
});

describe("TurnRunner", () => {
	test("Stop during MCQ revision verification preserves the original even if the verifier later approves", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const original: Cell = { id: "c_mcq", turnId: "t_original", createdAt: notebook.createdAt, kind: "question", question: mcqQuestion("original") };
		notebook.cells.push(original);
		const entered = Promise.withResolvers<AbortSignal>();
		const verdict = Promise.withResolvers<{ ok: true }>();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store, async (_q, options) => {
			entered.resolve(options.signal);
			return verdict.promise;
		});
		const { turnId } = await runner.startPrompt({ text: "Clarify", parentId: original.id, quote: { cellId: original.id, text: "original" } });
		expect(runner.reviseCell("original", "clarified").ok).toBe(true);
		await box.connection!.play();
		const signal = await entered.promise;
		expect(runner.busy).toBe(true);
		await runner.abort();
		expect(signal.aborted).toBe(true);
		verdict.resolve({ ok: true });
		await awaitTurnEnd(runner);
		expect(notebook.turns[turnId].status).toBe("aborted");
		expect(notebook.cells).toEqual([original]);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([original]);
	});

	test("MCQ is unpublished until verified; rejection leaves no question in memory, SSE or storage", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const verdict = Promise.withResolvers<{ ok: true } | { ok: false; error: string }>();
		let accept = false;
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store, async () => accept ? { ok: true } : verdict.promise);
		await runner.startPrompt({ text: "Quiz me" });
		const visible: Cell[] = [];
		runner.subscribe((event) => { if (event.type === "cell") visible.push(event.cell); });
		const call = { toolName: "pose_question", arguments: mcqQuestion("candidate") };
		const pending = runHostTool(call, runner);
		expect(notebook.cells.some((cell) => cell.kind === "question")).toBe(false);
		expect(visible.some((cell) => cell.kind === "question")).toBe(false);
		verdict.resolve({ ok: false, error: "Independent solution is 10; no option matches." });
		expect((await pending).isError).toBe(true);
		expect(notebook.cells.some((cell) => cell.kind === "question")).toBe(false);
		expect((await store.loadNotebook(notebook.id))?.cells.some((cell) => cell.kind === "question")).toBe(false);
		accept = true;
		expect((await runHostTool(call, runner)).isError).not.toBe(true);
		expect(notebook.cells.filter((cell) => cell.kind === "question")).toHaveLength(1);
		expect(visible.filter((cell) => cell.kind === "question")).toHaveLength(1);
		await box.connection!.play();
		await awaitTurnEnd(runner);
	});

	test("stopping during verification prevents a late successful verdict from publishing", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const verdict = Promise.withResolvers<{ ok: true }>();
		const entered = Promise.withResolvers<AbortSignal>();
		const { runner } = makeRunner(notebook, kyoshiDir, [], store, async (_q, options) => {
			entered.resolve(options.signal);
			return verdict.promise;
		});
		await runner.startPrompt({ text: "Quiz me" });
		const pending = runHostTool({ toolName: "pose_question", arguments: mcqQuestion("late") }, runner);
		const signal = await entered.promise;
		await runner.abort();
		expect(signal.aborted).toBe(true);
		verdict.resolve({ ok: true });
		expect((await pending).isError).toBe(true);
		await awaitTurnEnd(runner);
		expect(notebook.cells.some((cell) => cell.kind === "question")).toBe(false);
		expect((await store.loadNotebook(notebook.id))?.cells.some((cell) => cell.kind === "question")).toBe(false);
	});

	test("MCQ revision rejection preserves the original question and learner answer", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const original: Cell = { id: "c_mcq", turnId: "t_original", createdAt: notebook.createdAt, kind: "question", question: mcqQuestion("original"), response: { type: "mcq", selected: [1], correct: false, at: notebook.createdAt } };
		notebook.cells.push(original);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store, async (q) => {
			expect(q.prompt).toBe("Question changed");
			return { ok: false, error: "The explanation uses different givens." };
		});
		const { turnId } = await runner.startPrompt({ text: "Change the givens", parentId: original.id, quote: { cellId: original.id, text: "original" } });
		expect(runner.reviseCell("original", "changed").ok).toBe(true);
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.cells).toEqual([original]);
		expect(notebook.turns[turnId].status).toBe("error");
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([original]);
	});

	test("replays a recorded agent turn into cells, content, and activity", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const lines = (await Bun.file("test/fixtures/rpc-turn.jsonl").text()).trim().split("\n");
		const frames = lines.map((l) => JSON.parse(l) as RpcFrame);

		const { runner } = makeRunner(notebook, kyoshiDir, frames);
		const events: ServerEvent[] = [];
		runner.subscribe((ev) => events.push(ev));

		await runner.startPrompt({ text: "Teach me Bayes' theorem" });
		await (runner["connection"] as FakeAgent).play();
		await awaitTurnEnd(runner);

		// Title was auto-set from the prompt.
		expect(notebook.title).toBe("Teach me Bayes' theorem");

		const turn = notebook.turns[Object.keys(notebook.turns)[0]];
		expect(turn.status).toBe("completed");
		expect(turn.kind).toBe("prompt");

		// Question-first agents still get to write their one substantive reply, placed above the question.
		const kinds = notebook.cells.map((c) => c.kind);
		expect(kinds).toEqual(["prompt", "content", "question"]);
		const deltas = frames
			.filter((f) => f.type === "message_update")
			.map((f) => f.assistantMessageEvent)
			.flatMap((ev) =>
				typeof ev === "object" && ev !== null && "type" in ev && ev.type === "text_delta" &&
				"delta" in ev && typeof ev.delta === "string" ? [ev.delta] : [],
			)
			.join("");
		const content = notebook.cells[1] as Extract<Cell, { kind: "content" }>;
		expect(content.markdown).toBe(deltas + "\n\n");
		expect(content.status).toBe("done");
		expect(content.turnId).toBe(turn.id);

		expect(notebook.cells[2].parentId).toBe(turn.parentId);

		// One activity entry per recorded non-host tool_execution_start (read, read, write), all done.
		expect(turn.activity.map((a) => a.tool)).toEqual(["read", "read", "write"]);
		expect(turn.activity.map((a) => a.status)).toEqual(["done", "done", "done"]);
		expect(turn.activity[0].label).toBe("read notes.md");

		// The pose_question host call produced a question cell.
		const q = notebook.cells[2] as Extract<Cell, { kind: "question" }>;
		expect(q.question.type).toBe("short");
		expect(q.response).toBeUndefined();

		// Events were broadcast.
		expect(events.some((e) => e.type === "cell")).toBe(true);
		expect(events.some((e) => e.type === "turn")).toBe(true);
		expect(events.some((e) => e.type === "meta")).toBe(true);

		// Persisted to disk.
		const reloaded = await store.loadNotebook(notebook.id);
		expect(reloaded?.cells.length).toBe(notebook.cells.length);
	});

	test("MCQ feedback ends at its next question without a duplicate recap; the following reply still streams", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "pose_question", arguments: mcqQuestion("first") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "quiz me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);
		const first = notebook.cells[1];
		fake.prepareTurn([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Correct. Here is the next step." } },
			{ type: "host_tool_call", id: "h2", toolCallId: "tc2", toolName: "pose_question", arguments: mcqQuestion("next") },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Correct. Here is the next step again." } },
			{ type: "message_end", message: { role: "assistant" } },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.answer(first.id, { type: "mcq", selected: [0] });
		await fake.play();
		await awaitTurnEnd(runner);

		expect(Object.values(notebook.turns).filter((turn) => turn.kind === "answers")).toHaveLength(1);
		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "question", "content", "question"]);
		const content = notebook.cells[2] as Extract<Cell, { kind: "content" }>;
		expect(content.markdown).toBe("Correct. Here is the next step.");
		expect(content.status).toBe("done");
		const reloaded = await store.loadNotebook(notebook.id);
		expect(reloaded?.cells).toEqual(notebook.cells);
		const markdown = await Bun.file(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`)).text();
		expect(markdown).not.toContain("next step again");

		fake.prepareTurn([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "A separate explanation." } },
			{ type: "prompt_result", status: "completed" },
		]);
		const { turnId } = await runner.startPrompt({ text: "Explain without another question" });
		await fake.play();
		await awaitTurnEnd(runner);
		expect(notebook.cells.filter((cell) => cell.turnId === turnId && cell.kind === "content")).toEqual([
			expect.objectContaining({ markdown: "A separate explanation.", status: "done" }),
		]);
	});

	test("a lesson written after its question goes above it, a retried question is not posted twice, and the answer reads as the latest cell", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		let verifications = 0;
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "pose_question", arguments: mcqQuestion("check") },
			{ type: "host_tool_call", id: "h2", toolCallId: "tc2", toolName: "pose_question", arguments: mcqQuestion("check") },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "## Step one\n\nThe lesson." } },
			{ type: "message_end", message: { role: "assistant" } },
			{ type: "prompt_result", status: "completed" },
		], store, async () => {
			verifications++;
			return { ok: true };
		});
		await runner.startPrompt({ text: "teach me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);

		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "content", "question"]);
		expect((notebook.cells[1] as Extract<Cell, { kind: "content" }>).markdown.trim()).toBe("## Step one\n\nThe lesson.");
		expect(verifications).toBe(1);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual(notebook.cells);

		fake.prepareTurn([{ type: "prompt_result", status: "completed" }]);
		await runner.answer(notebook.cells[2].id, { type: "mcq", selected: [0] });
		await fake.play();
		await awaitTurnEnd(runner);
		expect(fake.messages.at(-1)).not.toContain("earlier in the notebook");
	});

	test("answering an earlier question places the reply in place, below it and above later cells", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "pose_question", arguments: mcqQuestion("old") },
			{ type: "prompt_result", status: "completed" },
		], store);
		await runner.startPrompt({ text: "quiz me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);
		const old = notebook.cells[1];
		fake.prepareTurn([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Later lesson." } },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "move on" });
		await fake.play();
		await awaitTurnEnd(runner);

		// Mirror the web client: insert new cells after the event's predecessor.
		const client = notebook.cells.map((c) => c.id);
		runner.subscribe((ev) => {
			if (ev.type !== "cell" || client.includes(ev.cell.id)) return;
			const at = ev.after === null ? 0 : client.indexOf(ev.after!) + 1;
			expect(at).toBeGreaterThan(0);
			client.splice(at, 0, ev.cell.id);
		});
		fake.prepareTurn([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Feedback on the old answer." } },
			{ type: "host_tool_call", id: "h2", toolCallId: "tc2", toolName: "pose_question", arguments: mcqQuestion("retry") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.answer(old.id, { type: "mcq", selected: [0] });
		await fake.play();
		await awaitTurnEnd(runner);

		const text = (c: Cell) => c.kind === "content" ? c.markdown : c.kind === "question" ? c.question.prompt : c.kind === "prompt" ? c.text : c.kind;
		const order = ["quiz me", "Question old", "Feedback on the old answer.", "Question retry", "move on", "Later lesson."];
		expect(notebook.cells.map(text)).toEqual(order);
		expect(client).toEqual(notebook.cells.map((c) => c.id));
		expect(fake.messages.at(-1)).toContain("above 2 later cells");
		expect((await store.loadNotebook(notebook.id))?.cells.map(text)).toEqual(order);
	});

	test("show_tensor_diagram adds a tensor cell between text cells; bad source is rejected with line errors", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const source = "X = input t d\nW = input d e\nY = einsum X W -> t e";
		const frames: RpcFrame[] = [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Before " } },
			{
				type: "host_tool_call",
				id: "h1",
				toolCallId: "tc1",
				toolName: "show_tensor_diagram",
				arguments: { title: "Linear layer", source, caption: "Contracts $d$." },
			},
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "after" } },
			{ type: "prompt_result", status: "completed" },
		];
		const { runner } = makeRunner(notebook, kyoshiDir, frames, store);
		await runner.startPrompt({ text: "draw it" });
		await (runner["connection"] as FakeAgent).play();
		await awaitTurnEnd(runner);

		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "content", "tensor", "content"]);
		const md = await Bun.file(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`)).text();
		expect(md).toContain("**Linear layer**\n\n```tensor\n" + source + "\n```\n\nContracts $d$.");

		const bad = await runHostTool(
			{ toolName: "show_tensor_diagram", arguments: { title: "Bad", source: "X = input t d\nY = einsum X Z -> t" } },
			runner,
		);
		expect(bad.isError).toBe(true);
		expect(bad.text).toContain("line 2: Z is not defined");

		// Parses fine but would draw ~2700 px wide: rejected with a split hint, no cell.
		const longChain = ["X0 = input t d", ...Array.from({ length: 30 }, (_, i) => `X${i + 1} = map "f" X${i}`)].join("\n");
		const tooBig = await runHostTool({ toolName: "show_tensor_diagram", arguments: { title: "Long", source: longChain } }, runner);
		expect(tooBig.isError).toBe(true);
		expect(tooBig.text).toContain("too large");
		expect(notebook.cells.filter((c) => c.kind === "tensor")).toHaveLength(1);
	});

	test("Ask revises an existing passage in place, persists and exports it, and never adds reply cells", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const before = "## Bayes\n\n" + "Keep this learner annotation.\n".repeat(100);
		const passage = "The denominator normalizes the result.";
		const replacement = "The denominator $P(B)$ counts all ways the evidence can occur, so the posterior probabilities sum to one.";
		const target: Cell = {
			id: "c_lesson", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done",
			markdown: before + passage + "\n\nKeep this final example.",
		};
		const other: Cell = { ...target, id: "c_other", markdown: "Unrelated learner notes." };
		notebook.cells.push(target, other);
		await store.saveNotebook(notebook);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Do not append this reply." } },
			{ type: "message_end", message: { role: "assistant" } },
			{ type: "prompt_result", status: "completed" },
		], store);
		const events: string[] = [];
		runner.subscribe((ev) => {
			if (ev.type === "cell") events.push(`cell:${ev.cell.id}`);
			if (ev.type === "turn") events.push(`turn:${ev.turn.status}`);
		});
		const request = "Why is the denominator there?";
		const { turnId } = await runner.startPrompt({ text: request, parentId: target.id, quote: { cellId: target.id, text: passage } });
		expect(notebook.turns[turnId].edit).toEqual({ cellId: target.id, quote: passage, request });
		expect(notebook.turns[turnId].parentId).toBeUndefined();
		expect(notebook.title).toBe("Untitled notebook");
		expect(box.connection!.messages[0]).toContain(JSON.stringify(target.markdown));
		expect(box.connection!.messages[0]).toContain(JSON.stringify(passage));
		expect(box.connection!.messages[0]).toContain(JSON.stringify(request));
		expect(await runHostTool({ toolName: "revise_cell", arguments: { oldText: passage, newText: replacement } }, runner)).not.toHaveProperty("isError", true);
		for (const toolName of ["pose_question", "show_tensor_diagram", "grade_response"]) {
			expect((await runHostTool({ toolName, arguments: {} }, runner)).isError).toBe(true);
		}
		expect(notebook.cells).toEqual([target, other]);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([target, other]);
		expect(events.filter((event) => event.startsWith("cell:"))).toEqual([]);
		const commitGate = pauseNextSave(store);
		await box.connection!.play();
		await commitGate.entered;
		expect(notebook.cells).toEqual([target, other]);
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect(runner.busy).toBe(true);
		commitGate.release();
		await awaitTurnEnd(runner);

		const updated = { ...target, markdown: before + replacement + "\n\nKeep this final example." };
		expect(notebook.cells).toEqual([updated, other]);
		expect(notebook.cells[0].turnId).toBe("t_original");
		expect(notebook.turns[turnId].status).toBe("completed");
		expect(notebook.turns[turnId].edit?.updated).toBe(true);
		expect(events.slice(-2)).toEqual([`cell:${target.id}`, "turn:completed"]);
		const reloaded = await store.loadNotebook(notebook.id);
		expect(reloaded?.cells).toEqual([updated, other]);
		expect(reloaded?.turns[turnId].edit).toMatchObject({ updated: true, previous: target.markdown });
		const markdown = await readFile(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`), "utf8");
		expect(markdown).toContain(updated.markdown);
		expect(markdown).not.toContain(passage);
		expect(markdown).not.toContain("Thread");
		expect(markdown).not.toContain(request);
		expect(markdown).not.toContain("Do not append this reply.");
	});

	test("Ask changes only the editable field for prompts, answered questions, and tensor captions, including legacy thread cells", async () => {
		const base = { id: "c_target", createdAt: "2026-01-01T00:00:00.000Z", turnId: "t_original", parentId: "c_root" };
		const cases: { cell: Cell; oldText: string; newText: string; expected: Cell }[] = [
			{
				cell: { ...base, kind: "prompt", text: "Original request", quote: { cellId: "c_root", text: "Old quote" } },
				oldText: "Original", newText: "Clarified",
				expected: { ...base, kind: "prompt", text: "Clarified request", quote: { cellId: "c_root", text: "Old quote" } },
			},
			{
				cell: { ...base, kind: "question", question: mcqQuestion("original"), response: { type: "mcq", selected: [1], correct: false, at: base.createdAt } },
				oldText: "original", newText: "clarified",
				expected: { ...base, kind: "question", question: mcqQuestion("clarified"), response: { type: "mcq", selected: [1], correct: false, at: base.createdAt } },
			},
			{
				cell: { ...base, kind: "question", question: { type: "short", prompt: "Original question", answers: ["4"], tolerance: { abs: 0.01 }, log: "e", explanation: "Keep the explanation" }, response: { type: "short", input: "2+2", correct: true, at: base.createdAt } },
				oldText: "Original", newText: "Clarified",
				expected: { ...base, kind: "question", question: { type: "short", prompt: "Clarified question", answers: ["4"], tolerance: { abs: 0.01 }, log: "e", explanation: "Keep the explanation" }, response: { type: "short", input: "2+2", correct: true, at: base.createdAt } },
			},
			{
				cell: { ...base, kind: "question", question: { type: "free", prompt: "Original question", rubric: "Keep the rubric", modelAnswer: "Keep the answer" }, response: { type: "free", text: "Learner reasoning", at: base.createdAt, feedback: { verdict: "partial", markdown: "Keep the feedback" } } },
				oldText: "Original", newText: "Clarified",
				expected: { ...base, kind: "question", question: { type: "free", prompt: "Clarified question", rubric: "Keep the rubric", modelAnswer: "Keep the answer" }, response: { type: "free", text: "Learner reasoning", at: base.createdAt, feedback: { verdict: "partial", markdown: "Keep the feedback" } } },
			},
			{
				cell: { ...base, kind: "tensor", title: "Original diagram", source: "X = input t d", caption: "Original caption" },
				oldText: "Original", newText: "Clarified",
				expected: { ...base, kind: "tensor", title: "Original diagram", source: "X = input t d", caption: "Clarified caption" },
			},
			{
				cell: { ...base, kind: "tensor", title: "Diagram", source: "X = input t d" },
				oldText: "", newText: "New caption",
				expected: { ...base, kind: "tensor", title: "Diagram", source: "X = input t d", caption: "New caption" },
			},
		];
		for (const { cell, oldText, newText, expected } of cases) {
			const kyoshiDir = await tempDir();
			const store = new NotebookStore(kyoshiDir);
			const notebook = await store.createNotebook();
			const root: Cell = { ...base, id: "c_root", parentId: undefined, kind: "content", status: "done", markdown: "Root stays unchanged" };
			notebook.cells.push(root, cell);
			const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
			const { turnId } = await runner.startPrompt({ text: "Clarify this in place", parentId: root.id, quote: { cellId: cell.id, text: "" } });
			expect(runner.reviseCell(oldText, newText)).toEqual({ ok: true });
			await box.connection!.play();
			await awaitTurnEnd(runner);
			expect(notebook.cells).toEqual([root, expected]);
			expect((await store.loadNotebook(notebook.id))?.cells).toEqual(JSON.parse(JSON.stringify([root, expected])));
			expect(notebook.turns[turnId].edit).toMatchObject({ cellId: cell.id, request: "Clarify this in place", updated: true });
		}
	});

	test("ambiguous, overlapping, missing, empty, malformed and no-op replacements keep the original and surface an error", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const target: Cell = { id: "c_target", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done", markdown: "repeat repeat; aaa" };
		notebook.cells.push(target);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "This is not a revision." } },
			{ type: "prompt_result", status: "completed" },
		], store);
		expect(runner.reviseCell("repeat", "changed").ok).toBe(false);
		const { turnId } = await runner.startPrompt({ text: "Clarify", quote: { cellId: target.id, text: "repeat" } });
		for (const oldText of ["repeat", "aa", "missing", ""]) {
			expect((await runHostTool({ toolName: "revise_cell", arguments: { oldText, newText: "changed" } }, runner)).isError).toBe(true);
		}
		expect((await runHostTool({ toolName: "revise_cell", arguments: { oldText: "repeat repeat", newText: "repeat repeat" } }, runner)).isError).toBe(true);
		expect((await runHostTool({ toolName: "revise_cell", arguments: { oldText: 2, newText: "changed" } }, runner)).isError).toBe(true);
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.cells).toEqual([target]);
		expect(notebook.turns[turnId].status).toBe("error");
		expect(notebook.turns[turnId].error).toContain("no changes");
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([target]);
		expect(await readFile(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`), "utf8")).toContain(target.markdown);
	});

	test("staged replacements that cancel out become an unchanged-result error", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const target: Cell = { id: "c_target", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done", markdown: "Original" };
		notebook.cells.push(target);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		const { turnId } = await runner.startPrompt({ text: "Clarify", quote: { cellId: target.id, text: "" } });
		expect(runner.reviseCell("Original", "Changed")).toEqual({ ok: true });
		expect(runner.reviseCell("Changed", "Original")).toEqual({ ok: true });
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.turns[turnId].status).toBe("error");
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect(notebook.cells).toEqual([target]);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([target]);
	});

	test("aborting after multiple staged replacements discards them and preserves the original cell and export", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const target: Cell = { id: "c_target", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done", markdown: "Original learner text." };
		notebook.cells.push(target);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [], store);
		const { turnId } = await runner.startPrompt({ text: "Clarify", quote: { cellId: target.id, text: "Original" } });
		expect(runner.reviseCell("Original", "Intermediate")).toEqual({ ok: true });
		expect(runner.reviseCell("Intermediate", "Revised")).toEqual({ ok: true });
		expect(notebook.cells).toEqual([target]);
		await runner.abort();
		await awaitTurnEnd(runner);
		expect(box.connection!.aborted).toBe(true);
		expect(notebook.turns[turnId].status).toBe("aborted");
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect(notebook.cells).toEqual([target]);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([target]);
		expect(await readFile(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`), "utf8")).toContain(target.markdown);
		expect(runner.reviseCell("Original", "Too late").ok).toBe(false);
	});

	test("a model failure after a staged revision preserves the original and its reported error", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const target: Cell = { id: "c_target", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done", markdown: "Original" };
		notebook.cells.push(target);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "error", error: "model failed" }], store);
		const { turnId } = await runner.startPrompt({ text: "Clarify", quote: { cellId: target.id, text: "" } });
		expect(runner.reviseCell("Original", "Revised")).toEqual({ ok: true });
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.turns[turnId].status).toBe("error");
		expect(notebook.turns[turnId].error).toBe("model failed");
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect(notebook.cells).toEqual([target]);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([target]);
	});

	test("a failed revision commit keeps the original live and on disk and publishes an error, not an updated cell", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const target: Cell = { id: "c_target", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done", markdown: "Original" };
		notebook.cells.push(target);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		const { turnId } = await runner.startPrompt({ text: "Clarify", quote: { cellId: target.id, text: "" } });
		expect(runner.reviseCell("Original", "Revised")).toEqual({ ok: true });
		const events: ServerEvent[] = [];
		runner.subscribe((event) => events.push(event));
		const save = store.saveNotebook.bind(store);
		store.saveNotebook = async () => {
			store.saveNotebook = save;
			throw new Error("disk full");
		};
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.cells).toEqual([target]);
		expect((await store.loadNotebook(notebook.id))?.cells).toEqual([target]);
		expect(notebook.turns[turnId].status).toBe("error");
		expect(notebook.turns[turnId].error).toContain("disk full");
		expect(notebook.turns[turnId].edit?.updated).toBeUndefined();
		expect(events.some((event) => event.type === "cell")).toBe(false);
	});

	test("parentId without a quote retains legacy thread behavior", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const root: Cell = { id: "c_root", createdAt: notebook.createdAt, turnId: "t_original", kind: "content", status: "done", markdown: "Earlier lesson" };
		notebook.cells.push(root);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Legacy reply" } },
			{ type: "prompt_result", status: "completed" },
		], store);
		const { turnId } = await runner.startPrompt({ text: "Follow up", parentId: root.id });
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.turns[turnId].edit).toBeUndefined();
		expect(notebook.cells.map((cell) => cell.kind)).toEqual(["content", "prompt", "content"]);
		expect(notebook.cells.slice(1).every((cell) => cell.parentId === root.id)).toBe(true);
		expect(notebook.cells[0]).toEqual(root);
	});

	test("each answer gets its own answers turn below its question; re-answering conflicts", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const q2: Question = {
			type: "short",
			prompt: "2+2?",
			answers: ["4"],
			explanation: "obviously",
		};
		const frames: RpcFrame[] = [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "pose_question", arguments: mcqQuestion("one") },
			{ type: "host_tool_call", id: "h2", toolCallId: "tc2", toolName: "pose_question", arguments: q2 },
			{ type: "prompt_result", status: "completed" },
		];
		const { runner, box } = makeRunner(notebook, kyoshiDir, frames);
		await runner.startPrompt({ text: "quiz me" });
		await (runner["connection"] as FakeAgent).play();
		await awaitTurnEnd(runner);

		const questions = notebook.cells.filter((c): c is Extract<Cell, { kind: "question" }> => c.kind === "question");
		expect(questions.length).toBe(2);

		const first = questions[0].id;
		const second = questions[1].id;
		const answered1 = (await runner.answer(first, { type: "mcq", selected: [0] })) as Extract<
			Cell,
			{ kind: "question" }
		>;
		expect(answered1.response?.type === "mcq" && answered1.response.correct).toBe(true);
		// Feedback does not wait for the rest of the set.
		await awaitTurnEnd(runner);
		const fake = box.connection!;
		expect(fake.messages.length).toBe(2);
		expect(fake.messages[1]).toStartWith("[kyoshi] The learner answered a question.");
		expect(fake.messages[1]).toContain(`Cell ${first}`);
		expect(fake.messages[1]).not.toContain(`Cell ${second}`);
		expect(fake.messages[1]).toContain("1 other question of this set is still unanswered");

		const answered2 = (await runner.answer(second, { type: "short", input: "4" })) as Extract<
			Cell,
			{ kind: "question" }
		>;
		expect(answered2.response?.type === "short" && answered2.response.correct).toBe(true);
		await awaitTurnEnd(runner);
		expect(fake.messages.length).toBe(3);
		expect(fake.messages[2]).toContain(`Cell ${second}`);
		expect(fake.messages[2]).toContain("Then continue per your teaching mode");

		// Answering an already-answered cell is a 409.
		try {
			await runner.answer(first, { type: "mcq", selected: [1] });
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(TurnError);
			expect((error as TurnError).status).toBe(409);
			expect((error as TurnError).code).toBe("already_answered");
		}
		expect(fake.messages.length).toBe(3);

		const answersTurns = Object.values(notebook.turns).filter((t) => t.kind === "answers");
		expect(answersTurns.map((t) => [t.after, t.status, t.parentId])).toEqual([
			[first, "completed", questions[0].parentId],
			[second, "completed", questions[1].parentId],
		]);

		// Unknown cells are 404.
		try {
			await runner.answer("nope", { type: "mcq", selected: [] });
			expect.unreachable();
		} catch (error) {
			expect((error as TurnError).status).toBe(404);
		}
	});

	test("a parts check verifies each mcq part after its setup, grades picks, and leaves written parts to grade_response", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const check = {
			type: "parts",
			prompt: "Pipeline: tokenizer, IDF, LogisticRegression.",
			parts: [
				{ type: "mcq", prompt: "Which stages learn during `fit`?", options: [{ text: "tokenizer", correct: false }, { text: "IDF", correct: true }, { text: "LogisticRegression", correct: true }], explanation: "Both fit to data." },
				{ type: "free", prompt: "Why can the fitted pipeline transform test data?" },
			],
			rubric: "(b) every fitted stage is a Transformer",
			modelAnswer: "(b) fit replaced each Estimator by its model.",
		};
		const verified: string[] = [];
		let reject = true;
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store, async (q) => {
			verified.push(q.prompt);
			return reject ? { ok: false, error: "IDF does not learn." } : { ok: true };
		});
		await runner.startPrompt({ text: "Check me" });
		const rejected = await runHostTool({ toolName: "pose_question", arguments: check }, runner);
		expect(rejected.isError).toBe(true);
		expect(rejected.text).toContain("MCQ verification failed: part (a): IDF does not learn.");
		expect(notebook.cells.some((cell) => cell.kind === "question")).toBe(false);
		reject = false;
		expect((await runHostTool({ toolName: "pose_question", arguments: check }, runner)).isError).not.toBe(true);
		expect(verified).toEqual(Array(2).fill("Pipeline: tokenizer, IDF, LogisticRegression.\n\nWhich stages learn during `fit`?"));
		await box.connection!.play();
		await awaitTurnEnd(runner);

		const question = notebook.cells.find((cell) => cell.kind === "question")!;
		box.connection!.prepareTurn([{ type: "prompt_result", status: "completed" }]);
		await runner.answer(question.id, { type: "parts", answers: [{ type: "mcq", selected: [1, 2] }, { type: "free", text: "Every stage is a Transformer." }] });
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(question.kind === "question" && question.response).toMatchObject({ type: "parts", answers: [{ correct: true }, { text: "Every stage is a Transformer." }] });
		const message = box.connection!.messages.at(-1)!;
		expect(message).toContain(`Cell ${question.id} (parts): "Pipeline: tokenizer, IDF, LogisticRegression."`);
		expect(message).toContain(`   (a) mcq: "Which stages learn during \`fit\`?" — chose: "IDF | LogisticRegression" — correct`);
		expect(message).toContain(`   (b) free: "Why can the fitted pipeline transform test data?" — wrote:\n      Every stage is a Transformer.`);
		expect(message).toContain("Grade the written parts with grade_response");
		expect(runner.recordFeedback(question.id, "correct", "Right.")).toEqual({ ok: true });

		await expect(runner.answer(question.id, { type: "parts", answers: [] })).rejects.toMatchObject({ status: 409 });
	});

	test("a match is verified as its pairings, and grid, order, and match answers reach the agent cell by cell", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const check = {
			type: "parts",
			prompt: "Spark ML pipeline: tokenizer, IDF, LogisticRegression.",
			parts: [
				{ type: "match", prompt: "Kind of each stage?", choices: ["Estimator", "Transformer"], items: [{ text: "IDF", answer: "Estimator" }, { text: "Tokenizer", answer: "Transformer" }], explanation: "IDF learns." },
				{ type: "order", prompt: "Order the stages.", sequence: ["tokenizer", "IDF", "LogisticRegression"], explanation: "As listed." },
				{ type: "grid", prompt: "Cutoff", layout: "table", rowLabels: ["area", "df"], rows: [[{ answers: ["0.002"] }], [{ answers: ["20"] }]], explanation: "e" },
			],
		};
		const verified: { prompt: string; options: { text: string; correct: boolean }[] }[] = [];
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store, async (q) => {
			verified.push(q);
			return { ok: true };
		});
		await runner.startPrompt({ text: "Check me" });
		expect((await runHostTool({ toolName: "pose_question", arguments: check }, runner)).isError).not.toBe(true);
		expect(verified.map((q) => q.options.filter((o) => o.correct).map((o) => o.text))).toEqual([["IDF → Estimator", "Tokenizer → Transformer"]]);
		expect(verified[0]!.prompt).toStartWith("Spark ML pipeline: tokenizer, IDF, LogisticRegression.\n\nKind of each stage?");
		await box.connection!.play();
		await awaitTurnEnd(runner);

		const question = notebook.cells.find((cell) => cell.kind === "question")!;
		box.connection!.prepareTurn([{ type: "prompt_result", status: "completed" }]);
		await runner.answer(question.id, {
			type: "parts",
			answers: [{ type: "match", selected: [0, null] }, { type: "order", order: [1, 0, 2] }, { type: "grid", inputs: [["0.1/50"], ["21"]] }],
		});
		await box.connection!.play();
		await awaitTurnEnd(runner);
		const message = box.connection!.messages.at(-1)!;
		expect(message).toContain([
			`   (a) match: "Kind of each stage?" — 1/2 matched:`,
			`      "IDF" — chose "Estimator" — correct`,
			`      "Tokenizer" — left blank — incorrect; correct: "Transformer"`,
			`   (b) order: "Order the stages." — arranged: "IDF" → "tokenizer" → "LogisticRegression" — incorrect; correct order: "tokenizer" → "IDF" → "LogisticRegression"`,
			`   (c) grid: "Cutoff" — 1/2 cells correct:`,
			"      area: `0.1/50` — correct; key: 0.002",
			"      df: `21` — incorrect; key: 20",
		].join("\n"));
		expect(message).not.toContain("grade_response");
	});

	test("answers left waiting by the old whole-set rule are reported when the learner answers again", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const at = "2026-01-01T00:00:00.000Z";
		notebook.turns.t_set = { id: "t_set", kind: "prompt", status: "completed", activity: [] };
		notebook.turns.t_done = { id: "t_done", kind: "prompt", status: "completed", activity: [], answersReported: true };
		const question = (id: string, turnId: string, answered: boolean): Cell => ({
			id, createdAt: at, turnId, kind: "question", question: mcqQuestion(id),
			...(answered ? { response: { type: "mcq", selected: [0], correct: true, at } } : {}),
		});
		notebook.cells.push(
			question("c_reported", "t_done", true),
			question("c_stuck", "t_set", true),
			question("c_open", "t_set", false),
		);
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		await runner.startPrompt({ text: "warm up" });
		await box.connection!.play();
		await awaitTurnEnd(runner);

		await runner.answer("c_open", { type: "mcq", selected: [0] });
		while (runner.busy) await awaitTurnEnd(runner);
		expect(Object.values(notebook.turns).filter((t) => t.kind === "answers").map((t) => t.after)).toEqual(["c_stuck", "c_open"]);
		expect(box.connection!.messages.slice(1).map((m) => m.match(/Cell (\S+)/)?.[1])).toEqual(["c_stuck", "c_open"]);
	});

	test("both mode transitions retain notebook history and the saved OMP conversation", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		await runner.startPrompt({ text: "Remember the earlier lesson" });
		await box.connection!.play();
		await awaitTurnEnd(runner);
		const sessionDir = path.join(kyoshiDir, "sessions", notebook.id);
		await mkdir(sessionDir, { recursive: true });
		const sessionFile = path.join(sessionDir, "conversation.jsonl");
		const session = '{"message":"earlier conversation"}\n';
		await writeFile(sessionFile, session);
		const events: ServerEvent[] = [];
		runner.subscribe((event) => events.push(event));

		for (const teachingMode of ["adhd", "standard"] as const) {
			const history = structuredClone({ cells: notebook.cells, turns: notebook.turns });
			const previousProcess = box.connection!;
			const meta = await runner.updateMetadata({ teachingMode });
			expect(meta.teachingMode).toBe(teachingMode);
			expect(previousProcess.dead).toBe(true);
			expect(previousProcess.aborted).toBe(false);
			expect({ cells: notebook.cells, turns: notebook.turns }).toEqual(history);
			expect(await readFile(sessionFile, "utf8")).toBe(session);
			expect((await store.loadNotebook(notebook.id))?.teachingMode).toBe(teachingMode);
			expect(events.at(-1)).toEqual({ type: "meta", meta });
			await runner.startPrompt({ text: `Continue in ${teachingMode}` });
			expect(box.connection).not.toBe(previousProcess);
			await box.connection!.play();
			await awaitTurnEnd(runner);
		}
		expect(notebook.cells.filter((cell) => cell.kind === "prompt")).toHaveLength(3);
	});

	test("mode changes reject during turn finalization without mutating metadata or history", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		await runner.startPrompt({ text: "Keep this lesson" });
		const gate = pauseNextSave(store);
		await box.connection!.play();
		await gate.entered;
		const before = structuredClone(notebook);
		try {
			await expect(runner.updateMetadata({ title: "Rejected", teachingMode: "adhd" })).rejects.toMatchObject({
				status: 409, code: "turn_running",
			});
			expect(notebook).toEqual(before);
			expect(box.connection!.dead).toBe(false);
		} finally {
			gate.release();
		}
		await awaitTurnEnd(runner);
		await runner.updateMetadata({ teachingMode: "adhd" });
	});

	test("queued answers keep mode changes busy and drain once without dropping responses", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		await runner.startPrompt({ text: "Quiz" });
		const questionId = await runner.addQuestion(mcqQuestion("queued"));
		const answersDone = Promise.withResolvers<void>();
		runner.subscribe((event) => {
			if (event.type === "turn" && event.turn.kind === "answers" && event.turn.status === "completed") answersDone.resolve();
		});
		await runner.answer(questionId, { type: "mcq", selected: [0] });
		await expect(runner.updateMetadata({ teachingMode: "adhd" })).rejects.toMatchObject({ status: 409 });
		await box.connection!.play();
		await answersDone.promise;
		await awaitTurnEnd(runner);
		expect(box.connection!.messages).toHaveLength(2);
		expect(Object.values(notebook.turns).filter((turn) => turn.kind === "answers")).toHaveLength(1);
		const question = notebook.cells.find((cell) => cell.id === questionId);
		expect(question?.kind === "question" && question.response?.type === "mcq" && question.response.correct).toBe(true);
		await runner.updateMetadata({ teachingMode: "adhd" });
	});

	test("an answer being saved cannot race a mode change before its feedback turn", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		await runner.startPrompt({ text: "Quiz" });
		const questionId = await runner.addQuestion(mcqQuestion("saving"));
		await box.connection!.play();
		await awaitTurnEnd(runner);
		const gate = pauseNextSave(store);
		const answer = runner.answer(questionId, { type: "mcq", selected: [0] });
		await gate.entered;
		try {
			await expect(runner.updateMetadata({ teachingMode: "adhd" })).rejects.toMatchObject({ status: 409 });
			expect(notebook.teachingMode).toBe("standard");
		} finally {
			gate.release();
		}
		await answer;
		await awaitTurnEnd(runner);
		expect(box.connection!.messages).toHaveLength(2);
	});

	test("a failed metadata save publishes nothing and leaves persisted and live metadata unchanged", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner } = makeRunner(notebook, kyoshiDir, [], store);
		const before = structuredClone(notebook);
		const events: ServerEvent[] = [];
		runner.subscribe((event) => events.push(event));
		const save = store.saveNotebook.bind(store);
		store.saveNotebook = async () => { throw new Error("disk full"); };
		await expect(runner.updateMetadata({ title: "Not committed", teachingMode: "adhd" })).rejects.toThrow("disk full");
		expect(notebook).toEqual(before);
		expect(await store.loadNotebook(notebook.id)).toEqual(before);
		expect(events).toEqual([]);
		expect(runner.busy).toBe(false);
		store.saveNotebook = save;
		expect((await runner.updateMetadata({ title: "Committed", teachingMode: "adhd" })).teachingMode).toBe("adhd");
	});

	test("a mode commit holds turn admission and leaves title-only edits intact", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		const gate = pauseNextSave(store);
		const change = runner.updateMetadata({ teachingMode: "adhd" });
		await gate.entered;
		const rename = runner.updateMetadata({ title: "Renamed while committing" });
		try {
			await expect(runner.startPrompt({ text: "Too early" })).rejects.toMatchObject({ status: 409 });
			expect(notebook.teachingMode).toBe("standard");
			expect(notebook.cells).toEqual([]);
		} finally {
			gate.release();
		}
		await change;
		await rename;
		expect(notebook.title).toBe("Renamed while committing");
		expect(notebook.teachingMode).toBe("adhd");
		await runner.startPrompt({ text: "Continue" });
		await box.connection!.play();
		await awaitTurnEnd(runner);
	});

	test("a status read during a mode commit starts the agent with the committed prompt", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [], store);
		await runner.agentStatus();
		const gate = pauseNextSave(store);
		const change = runner.updateMetadata({ teachingMode: "adhd" });
		await gate.entered;
		const status = runner.agentStatus();
		gate.release();
		await change;
		await status;
		expect(box.spawnedModes).toEqual(["standard", "adhd"]);
	});
});

describe("TurnRunner decks", () => {
	const slideArgs = (title: string, body = `The idea of ${title}.`) => ({ title, body });
	const call = (toolName: string, args: unknown): HostToolCall => ({ toolName, arguments: args }) as unknown as HostToolCall;

	test("a deck prompt shows exactly one slide and its check; held prose is dropped and checks need the slide first", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook("deck");
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Let me plan five slides…" } },
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "pose_question", arguments: mcqQuestion("check") },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Done, posted." } },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "teach me Bayes" });
		const early = await runHostTool(call("pose_question", mcqQuestion("early")), runner);
		expect(early.isError).toBe(true);
		expect(early.text).toContain("show_slide first");
		const tooLong = await runHostTool(call("show_slide", slideArgs("Prior", "word ".repeat(200))), runner);
		expect(tooLong.isError).toBe(true);
		expect(tooLong.text).toContain("at most 120");
		const shown = await runHostTool(call("show_slide", slideArgs("Prior")), runner);
		expect(shown.isError).toBeUndefined();
		const second = await runHostTool(call("show_slide", slideArgs("Likelihood")), runner);
		expect(second.isError).toBe(true);
		expect(second.text).toContain("One slide per turn");
		await box.connection!.play();
		await awaitTurnEnd(runner);

		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide", "question"]);
		expect(notebook.cells[1]).toMatchObject({ kind: "slide", title: "Prior", body: "The idea of Prior." });
		const markdown = await Bun.file(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`)).text();
		expect(markdown).toContain("---\n\n## Prior\n\nThe idea of Prior.");
		expect(markdown).not.toContain("plan five slides");
	});

	test("prose written without show_slide becomes the turn's slide", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook("deck");
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "## Base rates\n\nMost tests are rare-event tests." } },
			{ type: "message_end", message: { role: "assistant" } },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "start" });
		await box.connection!.play();
		await awaitTurnEnd(runner);
		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide"]);
		expect(notebook.cells[1]).toMatchObject({ title: "Base rates", body: "Most tests are rare-event tests." });
		expect(Object.values(notebook.turns)[0]?.status).toBe("completed");
	});

	test("Continue and Skip start a turn without a prompt cell; only decks continue", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook("deck");
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "show_slide", arguments: slideArgs("Prior") },
			{ type: "host_tool_call", id: "h2", toolCallId: "tc2", toolName: "pose_question", arguments: mcqQuestion("check") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "teach me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);
		const slide = notebook.cells[1]!;

		fake.prepareTurn([
			{ type: "host_tool_call", id: "h3", toolCallId: "tc3", toolName: "show_slide", arguments: slideArgs("Likelihood") },
			{ type: "prompt_result", status: "completed" },
		]);
		const { turnId } = await runner.continueDeck(slide.id);
		expect(fake.messages.at(-1)).toContain("skipped the check");
		expect(fake.messages.at(-1)).toContain(notebook.cells[2]!.id);
		await fake.play();
		await awaitTurnEnd(runner);
		expect(notebook.turns[turnId]?.kind).toBe("continue");
		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide", "question", "slide"]);

		fake.prepareTurn([{ type: "prompt_result", status: "completed" }]);
		await runner.continueDeck(notebook.cells[3]!.id);
		expect(fake.messages.at(-1)).toContain("pressed Continue");
		await fake.play();
		await awaitTurnEnd(runner);
		expect(Object.values(notebook.turns).at(-1)).toMatchObject({ status: "error", error: "The teacher showed no slide." });

		await expect(runner.continueDeck("c_missing")).rejects.toMatchObject({ status: 400 });
		const plain = await store.createNotebook();
		const other = makeRunner(plain, kyoshiDir, []).runner;
		await expect(other.continueDeck("c_any")).rejects.toMatchObject({ status: 400, code: "not a deck" });
	});

	test("a wrong answer keeps its feedback on the slide and adds a retry slide; prose after it is dropped", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook("deck");
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "show_slide", arguments: slideArgs("Prior") },
			{ type: "host_tool_call", id: "h2", toolCallId: "tc2", toolName: "pose_question", arguments: mcqQuestion("check") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "teach me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);
		fake.prepareTurn([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Not quite: B ignores the base rate." } },
			{ type: "host_tool_call", id: "h3", toolCallId: "tc3", toolName: "show_slide", arguments: slideArgs("Prior, again") },
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Here is a retry." } },
			{ type: "host_tool_call", id: "h4", toolCallId: "tc4", toolName: "pose_question", arguments: mcqQuestion("retry") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.answer(notebook.cells[2]!.id, { type: "mcq", selected: [1] });
		await fake.play();
		await awaitTurnEnd(runner);
		expect(fake.messages.at(-1)).toContain("This is a deck");
		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide", "question", "content", "slide", "question"]);
		expect(notebook.cells[3]).toMatchObject({ markdown: "Not quite: B ignores the base rate." });
		expect(notebook.cells.some((c) => c.kind === "content" && c.markdown.includes("retry"))).toBe(false);
	});

	test("a composer question the agent answers inside the viewed slide revises it in place with no prompt cell", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook("deck");
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "show_slide", arguments: slideArgs("Prior", "The prior is P(A).") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "teach me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);
		const slide = notebook.cells[1]!;

		fake.prepareTurn([
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Sure!" } },
			{ type: "prompt_result", status: "completed" },
		]);
		const { turnId } = await runner.startPrompt({ text: "what does P(A) mean again?", slideId: slide.id });
		expect(fake.messages.at(-1)).toContain("viewing the deck slide");
		expect(notebook.turns[turnId]?.edit).toBeUndefined();
		const revised = await runHostTool(call("revise_cell", { oldText: "P(A).", newText: "P(A).\n\n> [!note] Refresher\n> P(A) is how likely A is before any evidence." }), runner);
		expect(revised.isError).toBeUndefined();
		expect(notebook.turns[turnId]?.edit).toMatchObject({ cellId: slide.id, request: "what does P(A) mean again?" });
		expect((await runHostTool(call("show_slide", slideArgs("Detour")), runner)).isError).toBe(true);
		await fake.play();
		await awaitTurnEnd(runner);

		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide"]);
		expect(notebook.cells[1]).toMatchObject({ id: slide.id, body: expect.stringContaining("[!note] Refresher") });
		expect(notebook.turns[turnId]).toMatchObject({ status: "completed", edit: { updated: true, previous: "The prior is P(A)." } });
		const markdown = await Bun.file(path.join(kyoshiDir, "notebooks", `${notebook.id}.md`)).text();
		expect(markdown).toContain("Refresher");
	});

	test("a composer question the agent answers with a detour slide shows the question on that slide", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook("deck");
		const { runner, box } = makeRunner(notebook, kyoshiDir, [
			{ type: "host_tool_call", id: "h1", toolCallId: "tc1", toolName: "show_slide", arguments: slideArgs("Prior") },
			{ type: "prompt_result", status: "completed" },
		]);
		await runner.startPrompt({ text: "teach me" });
		const fake = box.connection!;
		await fake.play();
		await awaitTurnEnd(runner);
		const slide = notebook.cells[1]!;

		fake.prepareTurn([{ type: "prompt_result", status: "completed" }]);
		await runner.startPrompt({ text: "how does this relate to spam filters?", slideId: slide.id });
		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide"]);
		expect((await runHostTool(call("show_slide", slideArgs("Spam filters")), runner)).isError).toBeUndefined();
		const late = await runHostTool(call("revise_cell", { oldText: "Prior", newText: "Prior!" }), runner);
		expect(late.isError).toBe(true);
		expect(late.text).toContain("already showed a slide");
		await fake.play();
		await awaitTurnEnd(runner);

		expect(notebook.cells.map((c) => c.kind)).toEqual(["prompt", "slide", "prompt", "slide"]);
		expect(notebook.cells[2]).toMatchObject({ text: "how does this relate to spam filters?" });
		expect(notebook.cells[1]).toMatchObject({ body: "The idea of Prior." });
		await expect(runner.startPrompt({ text: "x", slideId: "c_missing" })).rejects.toMatchObject({ status: 400 });
	});

	test("only decks get show_slide", () => {
		expect(hostToolsFor("deck").map((t) => t.name)).toContain("show_slide");
		expect(hostToolsFor("notebook").map((t) => t.name)).not.toContain("show_slide");
	});
});
