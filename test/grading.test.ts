import { describe, expect, test } from "bun:test";
import { MQ } from "../src/shared/grading/mq.js";
import { gradeAnswer, gradeMcq, gradeShort, validateQuestion, type QuestionArgs } from "../src/shared/grading/index.ts";
import { autoVerdict, mcqItems, type AutoResponse, type GridQuestion, type InputAnswer, type MatchQuestion, type Question } from "../src/shared/cells/question.ts";

/** The PySpark pipeline check that used to be posed as typed answers. */
const learnPart = {
	type: "mcq",
	prompt: "Which stages learn from the training data during `fit`?",
	options: [{ text: "tokenizer", correct: false }, { text: "IDF", correct: true }, { text: "LogisticRegression", correct: true }],
	explanation: "IDF learns document frequencies; LogisticRegression learns weights.",
};
const countPart = { type: "short", prompt: "How many stages of the fitted model are Estimators?", answers: ["0"], explanation: "fit replaced each Estimator by its model." };
const pipelineArgs = {
	type: "parts",
	prompt: "The pipeline has three stages in this order: tokenizer, IDF, LogisticRegression.",
	parts: [learnPart, countPart, { type: "free", prompt: "Why can the fitted pipeline transform test data?" }],
	rubric: "(c) Every stage is a Transformer.",
	modelAnswer: "(c) Each Estimator was replaced by the Transformer its fit returned.",
};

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

	test("short keeps its log base", () => {
		const { question } = validateQuestion({ type: "short", prompt: "p", answers: ["log(8)"], log: "2", explanation: "e" });
		expect(question?.type === "short" && question.log).toBe("2");
	});

	test("a parts check validates each part by its own type", () => {
		const { question, problems } = validateQuestion(pipelineArgs);
		expect(problems).toEqual([]);
		expect(question?.type === "parts" && question.parts.map((p) => p.type)).toEqual(["mcq", "short", "free"]);
		expect(question?.type === "parts" && question.rubric).toBe(pipelineArgs.rubric);

		const noWritten = validateQuestion({ type: "parts", prompt: "p", parts: [learnPart, countPart], rubric: "r" }).question;
		expect(noWritten?.type === "parts" && "rubric" in noWritten).toBe(false);

		expect(validateQuestion({ ...pipelineArgs, rubric: undefined }).problems).toEqual(["rubric is required when a part is free"]);
		expect(validateQuestion({ ...pipelineArgs, parts: [learnPart] }).problems).toEqual(["parts needs 2–6 sub-questions"]);
		expect(
			validateQuestion({ ...pipelineArgs, parts: [{ ...learnPart, options: learnPart.options.map((o) => ({ ...o, correct: false })) }, { type: "parts", prompt: "q" }] }).problems,
		).toEqual(["part (a): no option is marked correct", "part (b): parts cannot nest; give each part its own input type"]);
		expect(validateQuestion({ type: "free", prompt: "p", parts: ["Why?", "When?"], rubric: "r", modelAnswer: "m" } as never).problems).toEqual([
			`free takes no parts; for several sub-questions pose type "parts"`,
		]);
	});

	test("a typed pick among listed items is rejected", () => {
		const written = validateQuestion({ type: "free", prompt: "Which of these stages learn during `fit`?", rubric: "r", modelAnswer: "m" });
		expect(written.problems[0]).toStartWith("the prompt asks the learner to pick from listed items");
		const part = validateQuestion({ ...pipelineArgs, parts: [pipelineArgs.parts[0], { type: "free", prompt: "Which of the following holds?" }] });
		expect(part.problems[0]).toStartWith("part (b): the prompt asks the learner to pick");
		const pick = validateQuestion({ type: "mcq", prompt: "Which of these is right?", options: [{ text: "a", correct: true }, { text: "b", correct: false }], explanation: "e" });
		expect(pick.problems).toEqual([]);
	});

	test("labelled sub-questions behind one input are rejected; f(a) and f(b) in the text are not", () => {
		const labelled = "Model with $X_1, X_2$.\n\n(a) Write the Bonferroni cutoff.\n(b) Is case 9 outlying?";
		expect(validateQuestion({ type: "free", prompt: labelled, rubric: "r", modelAnswer: "m" }).problems[0]).toStartWith("the prompt holds labelled sub-questions");
		expect(validateQuestion({ type: "short", prompt: `**(a)** Area?\n**(b)** df?`, answers: ["1"], explanation: "e" }).problems[0]).toStartWith("the prompt holds labelled sub-questions");
		expect(validateQuestion({ type: "short", prompt: "Compute $f(a) - f(b)$ for $a=1$, $b=2$.", answers: ["1"], explanation: "e" }).problems).toEqual([]);
	});

	test("a grid builds a bracketed matrix or a labelled table and checks every cell", () => {
		const S = (jk: string) => ({ answers: [`S_{${jk}}`] });
		const matrix = validateQuestion({ type: "grid", prompt: "$X'X$", layout: "matrix", rows: [[S("22"), S("23")], [S("23"), S("33")]], explanation: "e" });
		expect(matrix).toEqual({
			problems: [],
			question: { type: "grid", prompt: "$X'X$", layout: "matrix", rows: [[S("22"), S("23")], [S("23"), S("33")]], explanation: "e" },
		});
		const table = validateQuestion({
			type: "grid", prompt: "ANOVA", layout: "table", rowLabels: ["Regression", "Error"], colLabels: ["SS", "df"],
			rows: [[{ given: "120" }, { answers: ["2"] }], [{ given: "80" }, { answers: ["20"] }]], tolerance: { abs: 0.5 }, log: "2", explanation: "e",
		}).question as GridQuestion;
		expect(table.rows[0]).toEqual([{ given: "120" }, { answers: ["2"] }]);
		expect([table.rowLabels, table.colLabels, table.tolerance, table.log]).toEqual([["Regression", "Error"], ["SS", "df"], { abs: 0.5 }, "2"]);

		const problems = (args: Partial<QuestionArgs>) => validateQuestion({ type: "grid", prompt: "p", layout: "matrix", rows: [[S("1"), S("2")]], explanation: "e", ...args }).problems;
		expect(problems({ rows: [[S("1"), S("2")], [S("3")]] })).toEqual(["row 2: every row needs the same 2 cells"]);
		expect(problems({ rows: [[{ answers: ["2**"] }, { answers: ["1"], given: "x" }]] })).toEqual([
			`row 1, column 1: answer "2**": ${MQ.checkKey("2**")}`,
			"row 1, column 2: give either answers (an input) or given (a value shown filled in)",
			"grid needs at least two input cells; a single value is a short question",
		]);
		expect(problems({ rowLabels: ["a"] })).toEqual([`a matrix has no labels; use layout "table" to label rows or columns`]);
		expect(problems({ layout: "table" })).toEqual([`a table needs rowLabels or colLabels; use layout "matrix" for an unlabelled vector or matrix`]);
		expect(problems({ layout: "table", colLabels: ["only one"] })).toEqual(["colLabels needs 2 non-empty labels, one per column"]);
	});

	test("an order needs 3–8 distinct items; a match keys each item to a choice it copies", () => {
		expect(validateQuestion({ type: "order", prompt: "p", sequence: ["map", "reduce"], explanation: "e" }).problems).toEqual(["order needs 3–8 non-empty items in sequence (two items are an mcq)"]);
		expect(validateQuestion({ type: "order", prompt: "p", sequence: ["map", "map ", "reduce"], explanation: "e" }).problems).toEqual(["order items must be distinct"]);
		const match = { type: "match" as const, prompt: "Kind of each stage?", choices: ["Estimator", "Transformer"], explanation: "e" };
		expect(validateQuestion({ ...match, items: [{ text: "IDF", answer: "Estimator" }, { text: "Tokenizer", answer: " Transformer" }] }).question).toEqual({
			...match,
			items: [{ text: "IDF", answer: 0 }, { text: "Tokenizer", answer: 1 }],
		});
		expect(validateQuestion({ ...match, items: [{ text: "IDF", answer: "Estimator" }, { text: "Tokenizer", answer: "Transformers" }] }).problems).toEqual([
			`item 2: answer "Transformers" must copy one of the choices exactly`,
		]);
	});

	test("a match is verified as the select-all question of its pairings, after a check's setup", () => {
		const match: MatchQuestion = { type: "match", prompt: "Kind of each stage?", choices: ["Estimator", "Transformer"], items: [{ text: "IDF", answer: 0 }, { text: "Tokenizer", answer: 1 }], explanation: "IDF learns." };
		const [{ mcq }] = mcqItems(match) as [{ mcq: Extract<Question, { type: "mcq" }> }];
		expect(mcq.options).toEqual([
			{ text: "IDF → Estimator", correct: true },
			{ text: "IDF → Transformer", correct: false },
			{ text: "Tokenizer → Estimator", correct: false },
			{ text: "Tokenizer → Transformer", correct: true },
		]);
		expect(mcq.prompt).toStartWith("Kind of each stage?\n\nEvery item below takes exactly one of the choices");
		expect(mcq.explanation).toBe("IDF learns.");
		const parts = mcqItems({ type: "parts", prompt: "Setup.", parts: [{ type: "short", prompt: "n?", answers: ["1"], explanation: "e" }, match] });
		expect(parts.map(({ label, mcq }) => [label, mcq.prompt.split("\n\n").slice(0, 2)])).toEqual([["(b)", ["Setup.", "Kind of each stage?"]]]);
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

describe("gradeAnswer", () => {
	const pipeline = validateQuestion(pipelineArgs).question!;
	const at = "2026-01-01T00:00:00.000Z";

	test("grades picks and values per part and stores written text", () => {
		expect(gradeAnswer("c1", pipeline, {
			type: "parts",
			answers: [{ type: "mcq", selected: [1, 2] }, { type: "short", input: "" }, { type: "free", text: "All transformers." }],
		}, at)).toEqual({
			type: "parts",
			answers: [
				{ type: "mcq", selected: [1, 2], correct: true },
				{ type: "short", input: "", correct: false },
				{ type: "free", text: "All transformers." },
			],
			at,
		});
	});

	test("rejects payloads that do not fit the question", () => {
		const free: InputAnswer = { type: "free", text: "x" };
		const wrong: InputAnswer[][] = [
			[{ type: "mcq", selected: [1] }, { type: "short", input: "0" }],
			[{ type: "free", text: "x" }, { type: "short", input: "0" }, free],
			[{ type: "mcq", selected: [3] }, { type: "short", input: "0" }, free],
		];
		for (const answers of wrong) {
			expect(gradeAnswer("c1", pipeline, { type: "parts", answers }, at)).toBeUndefined();
		}
		expect(gradeAnswer("c1", pipeline, free, at)).toBeUndefined();
		const single: Question = { type: "short", prompt: "p", answers: ["1/2"], explanation: "e" };
		expect(gradeAnswer("c1", single, { type: "short", input: "0.5" }, at)).toEqual({ type: "short", input: "0.5", correct: true, at });
	});

	test("grades a grid per cell, an order by position, and a match per item", () => {
		const grid = validateQuestion({
			type: "grid", prompt: "$X'X$ with a given trace", layout: "table", rowLabels: ["row 1", "row 2"], colLabels: ["1", "2"],
			rows: [[{ answers: ["S_{22}"] }, { answers: ["S_{23}", "S_{32}"] }], [{ given: "$S_{23}$" }, { answers: ["S_{33}"] }]], explanation: "e",
		}).question!;
		const graded = gradeAnswer("g", grid, { type: "grid", inputs: [["S_22", "S_32"], ["typed into a given cell", " "]] }, at) as AutoResponse & { at: string };
		expect(graded).toEqual({ type: "grid", inputs: [["S_22", "S_32"], ["", " "]], marks: [[true, true], [true, false]], correct: false, at });
		expect(autoVerdict(grid as GridQuestion, graded)).toBe("partial");
		expect(gradeAnswer("g", grid, { type: "grid", inputs: [["S_22", "S_23"], ["", "S_33"]] }, at)).toMatchObject({ correct: true });
		expect(gradeAnswer("g", grid, { type: "grid", inputs: [["S_22", "S_23"]] }, at)).toBeUndefined();
		expect(gradeAnswer("g", grid, { type: "grid", inputs: [["S_22", "S_23"], ["", 3]] } as never, at)).toBeUndefined();

		const order: Question = { type: "order", prompt: "p", sequence: ["map", "shuffle", "reduce"], explanation: "e" };
		expect(gradeAnswer("o", order, { type: "order", order: [0, 1, 2] }, at)).toEqual({ type: "order", order: [0, 1, 2], correct: true, at });
		expect(gradeAnswer("o", order, { type: "order", order: [0, 2, 1] }, at)).toMatchObject({ correct: false });
		for (const bad of [[0, 1], [0, 1, 1], [0, 1, 3]]) expect(gradeAnswer("o", order, { type: "order", order: bad }, at)).toBeUndefined();

		const match: MatchQuestion = { type: "match", prompt: "p", choices: ["Estimator", "Transformer"], items: [{ text: "IDF", answer: 0 }, { text: "Tokenizer", answer: 1 }], explanation: "e" };
		const partly = gradeAnswer("m", match, { type: "match", selected: [0, null] }, at) as AutoResponse & { at: string };
		expect(partly).toEqual({ type: "match", selected: [0, null], correct: false, at });
		expect(autoVerdict(match, partly)).toBe("partial");
		expect(autoVerdict(match, gradeAnswer("m", match, { type: "match", selected: [1, 0] }, at) as AutoResponse)).toBe("incorrect");
		expect(gradeAnswer("m", match, { type: "match", selected: [0, 1] }, at)).toMatchObject({ correct: true });
		for (const bad of [[0], [0, 2]]) expect(gradeAnswer("m", match, { type: "match", selected: bad }, at)).toBeUndefined();
	});
});
