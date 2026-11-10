import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HostToolCall, HostToolResult, PromptOutcome, RpcAgentState, RpcFrame, RpcModel } from "../src/server/omp.ts";
import { NotebookStore } from "../src/server/store.ts";
import { runHostTool } from "../src/server/tools.ts";
import { TurnError, TurnRunner } from "../src/server/turns.ts";
import type { Question } from "../src/shared/cells/question.ts";
import type { Cell, Notebook, ServerEvent, TeachingMode } from "../src/shared/types.ts";

const NON_EVENT_FRAMES = new Set(["ready", "response", "prompt_result", "host_tool_result"]);

/** Fake OmpProcess: replays recorded frames into the runner and records prompt messages. */
class FakeOmp {
	dead = false;
	messages: string[] = [];
	aborted = false;
	private eventListener: ((frame: RpcFrame) => void) | null = null;
	private promptResolve: ((outcome: PromptOutcome) => void) | null = null;
	private playDone = false;

	constructor(
		private readonly frames: RpcFrame[],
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

function makeRunner(notebook: Notebook, kyoshiDir: string, frames: RpcFrame[], store = new NotebookStore(kyoshiDir)): {
	runner: TurnRunner;
	box: { runner?: TurnRunner; omp?: FakeOmp; spawnedModes: TeachingMode[] };
} {
	const box: { runner?: TurnRunner; omp?: FakeOmp; spawnedModes: TeachingMode[] } = { spawnedModes: [] };
	const runner = new TurnRunner({
		root: kyoshiDir,
		kyoshiDir,
		ompBin: "omp",
		defaults: { model: null, thinking: "off" },
		store,
		notebook,
		ompFactory: (_sessionDir, teachingMode) => {
			box.spawnedModes.push(teachingMode);
			box.omp = new FakeOmp(frames, box);
			return box.omp;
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
	test("replays a recorded omp turn into cells, content, and activity", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const lines = (await Bun.file("test/fixtures/rpc-turn.jsonl").text()).trim().split("\n");
		const frames = lines.map((l) => JSON.parse(l) as RpcFrame);

		const { runner } = makeRunner(notebook, kyoshiDir, frames);
		const events: ServerEvent[] = [];
		runner.subscribe((ev) => events.push(ev));

		await runner.startPrompt({ text: "Teach me Bayes' theorem" });
		await (runner["omp"] as FakeOmp).play();
		await awaitTurnEnd(runner);

		// Title was auto-set from the prompt.
		expect(notebook.title).toBe("Teach me Bayes' theorem");

		const turn = notebook.turns[Object.keys(notebook.turns)[0]];
		expect(turn.status).toBe("completed");
		expect(turn.kind).toBe("prompt");

		// Exactly one prompt cell, then the posed question, then the streamed content.
		const kinds = notebook.cells.map((c) => c.kind);
		expect(kinds).toEqual(["prompt", "question", "content"]);

		const deltas = frames
			.filter((f) => f.type === "message_update")
			.map((f) => f.assistantMessageEvent)
			.filter((ev) => typeof ev === "object" && ev !== null && "type" in ev && ev.type === "text_delta")
			.map((ev) => (ev as { delta: string }).delta)
			.join("");
		const content = notebook.cells[2] as Extract<Cell, { kind: "content" }>;
		// The recorded assistant message_end on a non-empty cell appends a paragraph break.
		expect(content.markdown).toBe(deltas + "\n\n");
		expect(content.status).toBe("done");
		expect(content.turnId).toBe(turn.id);
		expect(notebook.cells[1].parentId).toBe(turn.parentId);

		// One activity entry per recorded non-host tool_execution_start (read, read, write), all done.
		expect(turn.activity.map((a) => a.tool)).toEqual(["read", "read", "write"]);
		expect(turn.activity.map((a) => a.status)).toEqual(["done", "done", "done"]);
		expect(turn.activity[0].label).toBe("read notes.md");

		// The pose_question host call produced a question cell.
		const q = notebook.cells[1] as Extract<Cell, { kind: "question" }>;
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

	test("a mid-stream pose_question splits content cells", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const frames: RpcFrame[] = [
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hello " } },
			{ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "hmm" } },
			{
				type: "host_tool_call",
				id: "h1",
				toolCallId: "tc1",
				toolName: "pose_question",
				arguments: mcqQuestion("q"),
			},
			{ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "world" } },
			{ type: "message_end", message: { role: "assistant" } },
			{ type: "prompt_result", status: "completed" },
		];
		const { runner } = makeRunner(notebook, kyoshiDir, frames);
		await runner.startPrompt({ text: "go" });
		await (runner["omp"] as FakeOmp).play();
		await awaitTurnEnd(runner);

		const kinds = notebook.cells.map((c) => c.kind);
		expect(kinds).toEqual(["prompt", "content", "question", "content"]);
		const [, c1, q, c2] = notebook.cells as [Cell, Cell, Cell, Cell];
		expect((c1 as Extract<Cell, { kind: "content" }>).markdown).toBe("Hello ");
		expect((c1 as Extract<Cell, { kind: "content" }>).status).toBe("done");
		expect((q as Extract<Cell, { kind: "question" }>).question.prompt).toBe("Question q");
		expect((c2 as Extract<Cell, { kind: "content" }>).markdown).toBe("world\n\n");
	});

	test("answering a full set sends exactly one answers turn; re-answering conflicts", async () => {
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
		await (runner["omp"] as FakeOmp).play();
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
		const answered2 = (await runner.answer(second, { type: "short", input: "4" })) as Extract<
			Cell,
			{ kind: "question" }
		>;
		expect(answered2.response?.type === "short" && answered2.response.correct).toBe(true);

		// Answering an already-answered cell is a 409.
		try {
			await runner.answer(first, { type: "mcq", selected: [1] });
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(TurnError);
			expect((error as TurnError).status).toBe(409);
			expect((error as TurnError).code).toBe("already_answered");
		}

		// Exactly one extra prompt: the [kyoshi] answers message naming both cells.
		await awaitTurnEnd(runner);
		const fake = box.omp!;
		expect(fake.messages.length).toBe(2);
		const answersMessage = fake.messages[1];
		expect(answersMessage).toStartWith("[kyoshi] The learner answered your question set.");
		expect(answersMessage).toContain(`Cell ${first}`);
		expect(answersMessage).toContain(`Cell ${second}`);
		expect(answersMessage).toContain(
			"Give brief, targeted feedback on the mistakes (and confirm what was right in one line), then continue the lesson or offer next steps.",
		);

		const answersTurn = Object.values(notebook.turns).find((t) => t.kind === "answers");
		expect(answersTurn?.status).toBe("completed");
		expect(answersTurn?.parentId).toBe(questions[0].parentId);

		// Unknown cells are 404.
		try {
			await runner.answer("nope", { type: "mcq", selected: [] });
			expect.unreachable();
		} catch (error) {
			expect((error as TurnError).status).toBe(404);
		}
	});

	test("both mode transitions retain notebook history and the saved OMP conversation", async () => {
		const kyoshiDir = await tempDir();
		const store = new NotebookStore(kyoshiDir);
		const notebook = await store.createNotebook();
		const { runner, box } = makeRunner(notebook, kyoshiDir, [{ type: "prompt_result", status: "completed" }], store);
		await runner.startPrompt({ text: "Remember the earlier lesson" });
		await box.omp!.play();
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
			const previousProcess = box.omp!;
			const meta = await runner.updateMetadata({ teachingMode });
			expect(meta.teachingMode).toBe(teachingMode);
			expect(previousProcess.dead).toBe(true);
			expect(previousProcess.aborted).toBe(false);
			expect({ cells: notebook.cells, turns: notebook.turns }).toEqual(history);
			expect(await readFile(sessionFile, "utf8")).toBe(session);
			expect((await store.loadNotebook(notebook.id))?.teachingMode).toBe(teachingMode);
			expect(events.at(-1)).toEqual({ type: "meta", meta });
			await runner.startPrompt({ text: `Continue in ${teachingMode}` });
			expect(box.omp).not.toBe(previousProcess);
			await box.omp!.play();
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
		await box.omp!.play();
		await gate.entered;
		const before = structuredClone(notebook);
		try {
			await expect(runner.updateMetadata({ title: "Rejected", teachingMode: "adhd" })).rejects.toMatchObject({
				status: 409, code: "turn_running",
			});
			expect(notebook).toEqual(before);
			expect(box.omp!.dead).toBe(false);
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
		const questionId = runner.addQuestion(mcqQuestion("queued"));
		const answersDone = Promise.withResolvers<void>();
		runner.subscribe((event) => {
			if (event.type === "turn" && event.turn.kind === "answers" && event.turn.status === "completed") answersDone.resolve();
		});
		await runner.answer(questionId, { type: "mcq", selected: [0] });
		await expect(runner.updateMetadata({ teachingMode: "adhd" })).rejects.toMatchObject({ status: 409 });
		await box.omp!.play();
		await answersDone.promise;
		await awaitTurnEnd(runner);
		expect(box.omp!.messages).toHaveLength(2);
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
		const questionId = runner.addQuestion(mcqQuestion("saving"));
		await box.omp!.play();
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
		expect(box.omp!.messages).toHaveLength(2);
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
		await box.omp!.play();
		await awaitTurnEnd(runner);
	});

	test("a status read during a mode commit starts omp with the committed prompt", async () => {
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
