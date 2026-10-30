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
});
