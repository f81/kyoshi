import { describe, expect, test, vi } from "bun:test";
import { stat } from "node:fs/promises";
import type { PromptOutcome, RpcFrame } from "../src/server/agent.ts";
import {
	verifyMcq,
	type McqVerifierAgent,
	type McqVerifierAgentOptions,
	type VerifyMcqOptions,
} from "../src/server/mcq-verifier.ts";
import type { Question } from "../src/shared/cells/question.ts";

type Stage =
	| { chunks: string[]; outcome?: PromptOutcome }
	| { throw: string }
	| { hang: true };

class FakeVerifierAgent implements McqVerifierAgent {
	readonly prompts: string[] = [];
	killed = false;
	closed = false;
	onPrompt: (() => void) | null = null;
	private listeners: ((frame: RpcFrame) => void)[] = [];

	constructor(private readonly stages: Stage[]) {}

	onEvent(listener: (frame: RpcFrame) => void): void {
		this.listeners.push(listener);
	}

	async prompt(message: string): Promise<PromptOutcome> {
		this.prompts.push(message);
		this.onPrompt?.();
		const stage = this.stages[this.prompts.length - 1];
		if (!stage) throw new Error("unexpected extra prompt");
		if ("throw" in stage) throw new Error(stage.throw);
		if ("hang" in stage) return new Promise<PromptOutcome>(() => {});
		for (const chunk of stage.chunks) {
			const frame: RpcFrame = {
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: chunk },
			};
			for (const listener of this.listeners) listener(frame);
		}
		return stage.outcome ?? { status: "completed" };
	}

	kill(): void {
		this.killed = true;
	}

	async close(): Promise<void> {
		this.closed = true;
	}
}

type Harness = {
	agent: FakeVerifierAgent;
	controller: AbortController;
	options: VerifyMcqOptions;
	config: () => McqVerifierAgentOptions;
};

function harness(stages: Stage[], extra: { timeoutMs?: number } = {}): Harness {
	const agent = new FakeVerifierAgent(stages);
	const controller = new AbortController();
	let config: McqVerifierAgentOptions | null = null;
	const options: VerifyMcqOptions = {
		root: "/tmp/kyoshi-workspace",
		command: "fake acp",
		signal: controller.signal,
		timeoutMs: extra.timeoutMs,
		createAgent: (value) => {
			config = value;
			return agent;
		},
	};
	return {
		agent,
		controller,
		options,
		config: () => {
			if (!config) throw new Error("the verifier never created an agent");
			return config;
		},
	};
}

function mcq(overrides: Partial<Extract<Question, { type: "mcq" }>> = {}): Extract<Question, { type: "mcq" }> {
	return {
		type: "mcq",
		prompt: "What is 2 + 2?",
		options: [
			{ text: "4", correct: true },
			{ text: "3", correct: false },
			{ text: "5", correct: false },
		],
		explanation: "2 + 2 = 4.",
		...overrides,
	};
}

function solve(indexes: number[], extra: Record<string, unknown> = {}): string {
	return JSON.stringify({ correctIndexes: indexes, solution: "The sum is 4.", ambiguous: false, ...extra });
}

async function exists(target: string): Promise<boolean> {
	try {
		await stat(target);
		return true;
	} catch {
		return false;
	}
}

describe("verifyMcq", () => {
	test("solves blindly, then reviews the key and explanation in a fresh disposable session", async () => {
		const { agent, options, config } = harness([
			{ chunks: [solve([0])] },
			{ chunks: [JSON.stringify({ valid: true, reason: "The key and explanation agree." })] },
		]);

		const result = await verifyMcq(mcq(), options);

		expect(result).toEqual({ ok: true });
		expect(agent.prompts).toHaveLength(2);
		expect(agent.killed).toBe(true);
		expect(agent.closed).toBe(true);

		const created = config();
		expect(created.hostTools).toEqual([]);
		expect(await exists(created.sessionDir)).toBe(false);

		const [blind, review] = agent.prompts;
		expect(blind).toContain("What is 2 + 2?");
		expect(blind).not.toContain("2 + 2 = 4.");
		expect(blind).not.toContain('"correct"');
		expect(blind).not.toContain("Notebook context");
		expect(review).toContain('"correctIndexes"');
		expect(review).toContain("2 + 2 = 4.");
	});

	test("rejects local question defects before starting an agent", async () => {
		let created = 0;
		const base = { root: "/tmp/kyoshi-workspace", command: "missing-agent", signal: new AbortController().signal };

		const noCorrect = await verifyMcq(mcq({ options: [{ text: "4", correct: false }, { text: "5", correct: false }] }), {
			...base,
			createAgent: () => {
				created += 1;
				throw new Error("must not create an agent");
			},
		});
		expect(noCorrect).toEqual({ ok: false, error: "No option is marked correct." });

		const blank = await verifyMcq(mcq({ options: [{ text: "4", correct: true }, { text: "  ", correct: false }] }), base);
		expect(blank.ok).toBe(false);
		if (!blank.ok) expect(blank.error).toContain("Option 1 has no text");

		const one = await verifyMcq(mcq({ options: [{ text: "4", correct: true }] }), base);
		expect(one.ok).toBe(false);
		if (!one.ok) expect(one.error).toContain("at least two options");

		const noExplanation = await verifyMcq(mcq({ explanation: " " }), base);
		expect(noExplanation.ok).toBe(false);
		if (!noExplanation.ok) expect(noExplanation.error).toContain("explanation");

		expect(created).toBe(0);
	});

	test("accepts an explicit select-all question with several correct options", async () => {
		const question = mcq({
			prompt: "Select every expression equal to 4.",
			options: [
				{ text: "2 + 2", correct: true },
				{ text: "3 + 1", correct: true },
				{ text: "2 × 3", correct: false },
			],
			explanation: "2 + 2 and 3 + 1 both equal 4.",
		});
		const { options } = harness([
			{
				chunks: [
					JSON.stringify({
						correctIndexes: [1, 0],
						solution: "Both 2 + 2 and 3 + 1 equal 4.",
						ambiguous: false,
					}),
				],
			},
			{ chunks: [JSON.stringify({ valid: true, reason: "Both keyed options are correct." })] },
		]);

		expect(await verifyMcq(question, options)).toEqual({ ok: true });
	});

	test("rejects a solver that disagrees with the authored key without asking for a review", async () => {
		const { agent, options } = harness([{ chunks: [solve([1])] }]);

		const result = await verifyMcq(mcq(), options);

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toContain("disagreed with the answer key");
			expect(result.error).toContain("solver: zero-based 1");
			expect(result.error).toContain("key: zero-based 0");
		}
		expect(agent.prompts).toHaveLength(1);
		expect(agent.killed).toBe(true);
	});

	test("rejects a solver that reports ambiguity", async () => {
		const { options } = harness([
			{ chunks: [solve([0], { ambiguous: true, solution: "Both 4 and 5 could be defended." })] },
		]);

		const result = await verifyMcq(mcq(), options);

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toContain("ambiguous");
			expect(result.error).toContain("Both 4 and 5 could be defended.");
		}
	});

	test("rejects malformed or incomplete solver output", async () => {
		const cases: { name: string; output: string }[] = [
			{ name: "empty", output: "" },
			{ name: "prose", output: "Option 0 is correct." },
			{ name: "missing indexes", output: JSON.stringify({ solution: "x", ambiguous: false }) },
			{ name: "no correct option", output: solve([]) },
			{ name: "out of range", output: solve([3]) },
			{ name: "negative", output: solve([-1]) },
			{ name: "fractional", output: solve([0.5]) },
			{ name: "duplicate", output: solve([0, 0]) },
			{ name: "missing solution", output: JSON.stringify({ correctIndexes: [0], ambiguous: false }) },
			{ name: "missing ambiguity", output: JSON.stringify({ correctIndexes: [0], solution: "x" }) },
			{ name: "array", output: "[]" },
		];

		for (const entry of cases) {
			const { agent, options } = harness([{ chunks: [entry.output] }]);
			const result = await verifyMcq(mcq(), options);
			expect(result.ok, entry.name).toBe(false);
			if (!result.ok) {
				expect(result.error, entry.name).toMatch(
					/no output|malformed JSON|JSON object|no correct option|correctIndexes|correct index|solution|ambiguous/,
				);
			}
			expect(agent.prompts, entry.name).toHaveLength(1);
		}
	});

	test("rejects a review that finds the key or explanation wrong", async () => {
		const { agent, options } = harness([
			{ chunks: [solve([0])] },
			{
				chunks: [
					JSON.stringify({
						valid: false,
						reason: "The explanation names 10 while the key marks 4.",
					}),
				],
			},
		]);

		const result = await verifyMcq(mcq(), options);

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("explanation names 10 while the key marks 4");
		expect(agent.prompts).toHaveLength(2);
	});

	test("rejects malformed or incomplete review output", async () => {
		const outputs = ["", "not json", JSON.stringify({ valid: true }), JSON.stringify({ reason: "ok" }), JSON.stringify({ valid: "yes", reason: "ok" })];
		for (const output of outputs) {
			const { options } = harness([{ chunks: [solve([0])] }, { chunks: [output] }]);
			const result = await verifyMcq(mcq(), options);
			expect(result.ok, output).toBe(false);
			if (!result.ok) expect(result.error).toMatch(/no output|malformed JSON|verdict|explain/);
		}
	});

	test("rejects agent refusals, errors, aborts, and thrown prompts", async () => {
		const outcomes: { stage: Stage; pattern: RegExp }[] = [
			{ stage: { chunks: [], outcome: { status: "error", error: "The agent refused the prompt." } }, pattern: /refused/ },
			{ stage: { chunks: [], outcome: { status: "error", error: "fake provider failure" } }, pattern: /fake provider failure/ },
			{ stage: { chunks: [], outcome: { status: "aborted" } }, pattern: /cancelled/ },
			{ stage: { throw: "bridge exploded" }, pattern: /bridge exploded/ },
		];
		for (const entry of outcomes) {
			const { agent, options } = harness([entry.stage]);
			const result = await verifyMcq(mcq(), options);
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.error).toMatch(entry.pattern);
			expect(agent.killed).toBe(true);
			expect(agent.closed).toBe(true);
		}
	});

	test("rejects an already-cancelled signal without creating an agent", async () => {
		const controller = new AbortController();
		controller.abort();
		let created = 0;
		const result = await verifyMcq(mcq(), {
			root: "/tmp/kyoshi-workspace",
			command: "fake acp",
			signal: controller.signal,
			createAgent: () => {
				created += 1;
				throw new Error("must not create an agent");
			},
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("cancelled");
		expect(created).toBe(0);
	});

	test("cancels a hung prompt, kills the agent, and removes the session directory", async () => {
		const { agent, options, controller, config } = harness([{ hang: true }]);
		const firstPrompt = Promise.withResolvers<void>();
		agent.onPrompt = () => firstPrompt.resolve();
		const verification = verifyMcq(mcq(), options);
		await firstPrompt.promise;

		controller.abort();
		const result = await verification;

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("cancelled");
		expect(agent.killed).toBe(true);
		expect(agent.closed).toBe(true);
		expect(agent.prompts).toHaveLength(1);
		expect(await exists(config().sessionDir)).toBe(false);
	});

	test("times out a hung prompt and removes the session directory", async () => {
		vi.useFakeTimers();
		try {
			const { agent, options, config } = harness([{ hang: true }], { timeoutMs: 100 });
			const firstPrompt = Promise.withResolvers<void>();
			agent.onPrompt = () => firstPrompt.resolve();
			const verification = verifyMcq(mcq(), options);
			await firstPrompt.promise;
			vi.advanceTimersByTime(100);

			const result = await verification;

			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.error).toContain("timed out");
			expect(agent.killed).toBe(true);
			expect(agent.closed).toBe(true);
			expect(await exists(config().sessionDir)).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	test("cleans up when the agent cannot be created", async () => {
		let sessionDir = "";
		const result = await verifyMcq(mcq(), {
			root: "/tmp/kyoshi-workspace",
			command: "bad acp",
			signal: new AbortController().signal,
			createAgent: (value) => {
				sessionDir = value.sessionDir;
				throw new Error("spawn failed");
			},
		});

		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain("spawn failed");
		expect(sessionDir).toContain("kyoshi-mcq-verify-");
		expect(await exists(sessionDir)).toBe(false);
	});

	test("accepts one surrounding Markdown JSON fence", async () => {
		const fenced = ["```json\n", solve([0]), "\n```"].join("");
		const { options } = harness([
			{ chunks: [fenced] },
			{ chunks: ["```json\n" + JSON.stringify({ valid: true, reason: "Valid." }) + "\n```"] },
		]);
		expect(await verifyMcq(mcq(), options)).toEqual({ ok: true });
	});
});
