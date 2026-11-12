import { describe, expect, test } from "bun:test";
import { MQ } from "../src/shared/grading/mq.js";
import { gradeMcq, gradeShort, validateQuestion } from "../src/shared/grading/index.ts";

describe("MQ key grading", () => {
	test("1/2", () => {
		const q = { id: "c1", answers: ["1/2"] };
		expect(MQ.grade({...q, id: "t" + Math.random()}, "0.5").ok).toBe(true);
		expect(MQ.grade({...q, id: "t" + Math.random()}, "2/4").ok).toBe(true);
		expect(MQ.grade({...q, id: "t" + Math.random()}, "0.6").ok).toBe(false);
	});

	test("2x symbolic", () => {
		expect(MQ.grade({ id: "c2", answers: ["2x"] }, "x+x").ok).toBe(true);
	});

	test("quoted text key", () => {
		expect(MQ.grade({ id: "c3", answers: ['"Major"'] }, "major.").ok).toBe(true);
	});
});

describe("gradeMcq", () => {
	const q = {
		options: [{ text: "a", correct: true }, { text: "b", correct: false }, { text: "c", correct: true }],
	};
	test("[0] wrong", () => {
		expect(gradeMcq(q, [0])).toBe(false);
	});
	test("[0,2] right", () => {
		expect(gradeMcq(q, [0, 2])).toBe(true);
	});
});

describe("gradeShort", () => {
	const q = { type: "short" as const, prompt: "", answers: ["1/2"], explanation: "" };
	test("0.5 correct", () => {
		expect(gradeShort("c1", q, "0.5")).toBe(true);
	});
	test("0.6 incorrect", () => {
		expect(gradeShort("c1", q, "0.6")).toBe(false);
	});
});

describe("validateQuestion", () => {
	test("short with bad key reports it", async () => {
		const { problems } = validateQuestion({
			type: "short",
			prompt: "p",
			answers: ["2**"],
			explanation: "e",
		});
		expect(problems.some((p) => p.startsWith('answer "2**"'))).toBe(true);
	});

	test("mcq with no correct option reports it", async () => {
		const { problems } = validateQuestion({
			type: "mcq",
			prompt: "p",
			options: [{ text: "a", correct: false }, { text: "b", correct: false }],
			explanation: "e",
		});
		expect(problems).toContain("no option is marked correct");
	});

	test("mcq whose correct option is clearly the longest is rejected", () => {
		const giveaway = validateQuestion({
			type: "mcq",
			prompt: "p",
			options: [
				{ text: "R² rises; adjusted R² can fall", correct: false },
				{ text: "R² never falls; adjusted R² falls unless the added F statistic exceeds 1", correct: true },
				{ text: "Both stay the same", correct: false },
			],
			explanation: "e",
		});
		expect(giveaway.question).toBeUndefined();
		expect(giveaway.problems.some((p) => p.startsWith("the correct option is clearly the longest"))).toBe(true);

		// Slightly longer correct answers and select-all sets with a long distractor stay allowed.
		for (const options of [
			[
				{ text: "Omitting X2 biases b1 when X1 and X2 are correlated", correct: true },
				{ text: "Omitting X2 biases b1 whenever beta2 is nonzero at all", correct: false },
			],
			[
				{ text: "a much longer correct option than the rest of them", correct: true },
				{ text: "short", correct: true },
				{ text: "also short", correct: false },
			],
		]) {
			expect(validateQuestion({ type: "mcq", prompt: "p", options, explanation: "e" }).problems).toEqual([]);
		}
	});

	test("free parts must be 2–6 non-empty strings", () => {
		const free = { type: "free", prompt: "p", rubric: "r", modelAnswer: "m" };
		expect(validateQuestion({ ...free, parts: ["Why?", "When?"] }).question).toEqual({ ...free, type: "free", parts: ["Why?", "When?"] });
		for (const parts of [["only one"], ["a", " "], ["a", "b", "c", "d", "e", "f", "g"]]) {
			expect(validateQuestion({ ...free, parts }).problems).toEqual(["parts, when given, must be 2–6 non-empty strings"]);
		}
	});

	test("repairs doubly-escaped newlines in rendered text, keeping LaTeX and code", () => {
		const { question } = validateQuestion({
			type: "mcq",
			prompt: "Line one:\\nLine two with $a\\neq b$",
			options: [
				{ text: "first\\nsecond", correct: true },
				{ text: "before\n```\nkeep \\n raw\n```", correct: false },
			],
			explanation: "Because $\\nu$ matters.\\n\\nSecond paragraph.",
		});
		expect(question).toEqual({
			type: "mcq",
			prompt: "Line one:\nLine two with $a\\neq b$",
			options: [
				{ text: "first\nsecond", correct: true },
				{ text: "before\n```\nkeep \\n raw\n```", correct: false },
			],
			explanation: "Because $\\nu$ matters.\n\nSecond paragraph.",
		});
	});
});
