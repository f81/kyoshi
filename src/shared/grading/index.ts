import { MQ } from "./mq.js";
import {
	isInputCell,
	partLabel,
	repairQuestionText,
	type GridCell,
	type GridQuestion,
	type InputAnswer,
	type PartResponse,
	type PartsQuestion,
	type Question,
	type QuestionAnswer,
	type QuestionPart,
	type QuestionResponse,
	type ShortQuestion,
} from "../cells/question.ts";

export function gradeMcq(
	q: { options: { correct: boolean }[] },
	selected: number[],
): boolean {
	return q.options.every((o, i) => o.correct === selected.includes(i));
}

export function gradeShort(
	cellId: string,
	q: { answers: string[]; tolerance?: { abs?: number } | { rel?: number }; log?: "e" | "2" | "10" },
	input: string,
): boolean {
	return MQ.grade({ id: cellId, answers: q.answers, tolerance: q.tolerance, log: q.log }, input).ok;
}

const isIndex = (i: unknown, length: number): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < length;

/** Grades every input cell of a grid like a short answer; `undefined` when the
 * inputs do not have the grid's shape. Given cells are stored blank and marked right. */
function gradeGrid(id: string, item: GridQuestion, inputs: unknown): PartResponse | undefined {
	if (!Array.isArray(inputs) || inputs.length !== item.rows.length) return undefined;
	const stored: string[][] = [];
	const marks: boolean[][] = [];
	for (const [i, row] of item.rows.entries()) {
		const given: unknown = inputs[i];
		if (!Array.isArray(given) || given.length !== row.length || given.some((x) => typeof x !== "string")) return undefined;
		stored.push(row.map((cell, j) => (isInputCell(cell) ? (given[j] as string) : "")));
		marks.push(row.map((cell, j) => {
			if (!isInputCell(cell)) return true;
			const input = given[j] as string;
			return input.trim() !== "" && gradeShort(`${id}@${i},${j}`, { answers: cell.answers, tolerance: item.tolerance, log: item.log }, input);
		}));
	}
	return { type: "grid", inputs: stored, marks, correct: marks.every((row) => row.every(Boolean)) };
}

/** Grades one input against its item; `undefined` when the payload does not fit it. */
function gradeInput(id: string, item: QuestionPart, answer: InputAnswer | undefined): PartResponse | undefined {
	if (answer?.type !== item.type) return undefined;
	if (item.type === "mcq" && answer.type === "mcq") {
		const { selected } = answer;
		const valid = Array.isArray(selected) && selected.every((i) => isIndex(i, item.options.length));
		return valid ? { type: "mcq", selected, correct: gradeMcq(item, selected) } : undefined;
	}
	if (item.type === "short" && answer.type === "short") {
		if (typeof answer.input !== "string") return undefined;
		return { type: "short", input: answer.input, correct: answer.input.trim() !== "" && gradeShort(id, item, answer.input) };
	}
	if (item.type === "grid" && answer.type === "grid") return gradeGrid(id, item, answer.inputs);
	if (item.type === "order" && answer.type === "order") {
		const { order } = answer;
		const n = item.sequence.length;
		if (!Array.isArray(order) || order.length !== n || !order.every((i) => isIndex(i, n)) || new Set(order).size !== n) return undefined;
		return { type: "order", order, correct: order.every((i, at) => i === at) };
	}
	if (item.type === "match" && answer.type === "match") {
		const { selected } = answer;
		if (!Array.isArray(selected) || selected.length !== item.items.length) return undefined;
		if (!selected.every((s) => s === null || isIndex(s, item.choices.length))) return undefined;
		return { type: "match", selected, correct: item.items.every((it, i) => selected[i] === it.answer) };
	}
	return answer.type === "free" && typeof answer.text === "string" ? { type: "free", text: answer.text } : undefined;
}

/** Grades a submission: auto inputs against their keys, written text stored
 * for the teacher. `undefined` when the payload does not fit the question. */
export function gradeAnswer(cellId: string, q: Question, answer: QuestionAnswer, at: string): QuestionResponse | undefined {
	if (q.type !== "parts") {
		if (answer.type === "parts") return undefined;
		const graded = gradeInput(cellId, q, answer);
		return graded && { ...graded, at };
	}
	if (answer.type !== "parts" || !Array.isArray(answer.answers) || answer.answers.length !== q.parts.length) return undefined;
	const answers: PartResponse[] = [];
	for (const [i, part] of q.parts.entries()) {
		const graded = gradeInput(`${cellId}#${i}`, part, answer.answers[i]);
		if (!graded) return undefined;
		answers.push(graded);
	}
	return { type: "parts", answers, at };
}

export interface QuestionArgs {
	type?: string;
	prompt?: string;
	options?: { text?: string; correct?: boolean }[];
	answers?: string[];
	tolerance?: { abs?: number } | { rel?: number };
	log?: "e" | "2" | "10";
	explanation?: string;
	/** grid only: `"matrix"` (brackets, no labels) or `"table"` (labelled). */
	layout?: string;
	/** grid only: cells row by row, each `{answers}` (an input) or `{given}` (shown). */
	rows?: { answers?: string[]; given?: string }[][];
	rowLabels?: string[];
	colLabels?: string[];
	/** order only: the items in their correct order. */
	sequence?: string[];
	/** match only: the shared choices, and each item with its choice's text. */
	choices?: string[];
	items?: { text?: string; answer?: string }[];
	/** parts only: the sub-questions, each `{type, prompt, …}` with its type's fields. */
	parts?: QuestionArgs[];
	rubric?: string;
	modelAnswer?: string;
}

const nonEmpty = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;

/** Distinct after trimming. */
const distinct = (texts: string[]): boolean => new Set(texts.map((t) => t.trim())).size === texts.length;

/** Most sub-questions one parts check may hold. */
const MAX_PARTS = 6;
const MAX_GRID_ROWS = 8;
const MAX_GRID_COLS = 6;

/** "Which of these …" asks for a pick among items the question names. */
const PICK_PROMPT = /\bwhich\s+(?:\w+\s+)?of\s+(?:these|those|the\s+following)\b/i;

const PICK_PROBLEM =
	`the prompt asks the learner to pick from listed items ("which of these …") but makes them type the pick; ` +
	`make the pick an mcq (mark every correct option for select-all), or a match when each listed item takes one of the same choices; ` +
	`if the reasoning must be written too, pose a parts question: the pick, then a free part asking why`;

/** "(a) …" and "(b) …" opening lines: several sub-questions behind one input. */
const LABELLED_PROMPT = /(?:^|\n)[ \t>*_]*\(a\)[\s\S]*\n[ \t>*_]*\(b\)/;

const LABELLED_PROBLEM =
	`the prompt holds labelled sub-questions ((a), (b), …) behind one input; ` +
	`pose a parts check with one input per sub-question, or a grid when they are values answered together`;

/**
 * A correct option that is clearly longer than every distractor can be picked
 * without knowing the material. Flag it when the shortest correct option is at
 * least 25% and 12 characters longer than the longest wrong one.
 */
function longestIsCorrectProblem(options: { text?: string; correct?: boolean }[]): string | undefined {
	const right: number[] = [];
	const wrong: number[] = [];
	for (const o of options) (o.correct === true ? right : wrong).push((o.text ?? "").trim().length);
	if (right.length === 0 || wrong.length === 0) return undefined;
	const shortestRight = Math.min(...right);
	const longestWrong = Math.max(...wrong);
	if (shortestRight < longestWrong * 1.25 || shortestRight - longestWrong < 12) return undefined;
	return `the correct option is clearly the longest (${shortestRight} vs at most ${longestWrong} characters), so it can be picked without knowing the material; trim it or give the distractors the same level of detail`;
}

function readTolerance(raw: QuestionArgs["tolerance"]): ShortQuestion["tolerance"] {
	const tol = raw as { abs?: number; rel?: number } | undefined;
	if (typeof tol?.abs === "number") return { abs: tol.abs };
	if (typeof tol?.rel === "number") return { rel: tol.rel };
	return undefined;
}

/** Problems with answer keys written in the short-answer grammar. */
function keyProblems(answers: unknown[], log: QuestionArgs["log"], at = ""): string[] {
	return answers.flatMap((a) => {
		const err = typeof a === "string" ? MQ.checkKey(a, log) : "keys must be strings";
		return err === null ? [] : [`${at}answer "${String(a)}": ${err}`];
	});
}

/** Labels for every row or column, when given. */
function readLabels(raw: unknown, count: number, name: string, problems: string[]): string[] | undefined {
	if (raw === undefined) return undefined;
	if (!Array.isArray(raw) || raw.length !== count || !raw.every(nonEmpty)) {
		problems.push(`${name} needs ${count} non-empty labels, one per ${name === "rowLabels" ? "row" : "column"}`);
		return undefined;
	}
	return [...raw];
}

function readGrid(args: QuestionArgs, prompt: string, problems: string[]): GridQuestion | undefined {
	const { layout } = args;
	if (layout !== "matrix" && layout !== "table") problems.push(`grid needs layout "matrix" or "table"`);
	const raw: unknown[] = Array.isArray(args.rows) ? args.rows : [];
	const width = Array.isArray(raw[0]) ? raw[0].length : 0;
	if (raw.length < 1 || raw.length > MAX_GRID_ROWS || width < 1 || width > MAX_GRID_COLS) {
		problems.push(`grid needs 1–${MAX_GRID_ROWS} rows of 1–${MAX_GRID_COLS} cells`);
	}
	const rows: GridCell[][] = [];
	let inputs = 0;
	for (const [i, row] of raw.entries()) {
		if (!Array.isArray(row) || row.length !== width) {
			problems.push(`row ${i + 1}: every row needs the same ${width} cells`);
			continue;
		}
		rows.push(row.flatMap((entry: unknown, j): GridCell[] => {
			const at = `row ${i + 1}, column ${j + 1}: `;
			const cell = (typeof entry === "object" && entry !== null ? entry : {}) as { answers?: unknown; given?: unknown };
			if (Array.isArray(cell.answers) === (cell.given !== undefined)) {
				problems.push(`${at}give either answers (an input) or given (a value shown filled in)`);
				return [];
			}
			if (!Array.isArray(cell.answers)) {
				if (!nonEmpty(cell.given)) problems.push(`${at}given must be non-empty text`);
				return nonEmpty(cell.given) ? [{ given: cell.given }] : [];
			}
			inputs++;
			if (cell.answers.length === 0) problems.push(`${at}needs at least one answer key`);
			problems.push(...keyProblems(cell.answers, args.log, at));
			return [{ answers: [...cell.answers] as string[] }];
		}));
	}
	if (raw.length > 0 && inputs < 2) problems.push("grid needs at least two input cells; a single value is a short question");
	let rowLabels: string[] | undefined;
	let colLabels: string[] | undefined;
	if (layout === "matrix" && (args.rowLabels !== undefined || args.colLabels !== undefined)) {
		problems.push(`a matrix has no labels; use layout "table" to label rows or columns`);
	}
	if (layout === "table") {
		if (args.rowLabels === undefined && args.colLabels === undefined) {
			problems.push(`a table needs rowLabels or colLabels; use layout "matrix" for an unlabelled vector or matrix`);
		}
		rowLabels = readLabels(args.rowLabels, raw.length, "rowLabels", problems);
		colLabels = readLabels(args.colLabels, width, "colLabels", problems);
	}
	if (!nonEmpty(args.explanation)) problems.push("explanation is required");
	if (problems.length > 0) return undefined;
	const tolerance = readTolerance(args.tolerance);
	return {
		type: "grid",
		prompt,
		layout: layout as GridQuestion["layout"],
		rows,
		...(rowLabels && { rowLabels }),
		...(colLabels && { colLabels }),
		...(tolerance && { tolerance }),
		...(args.log !== undefined && { log: args.log }),
		explanation: args.explanation!,
	};
}

/** Validates one auto-graded or free item. A free item is read as its prompt
 * only; the caller requires the rubric and model answer where they live. */
function readItem(args: QuestionArgs): { item?: QuestionPart; problems: string[] } {
	const problems: string[] = [];
	if (!nonEmpty(args.prompt)) problems.push("prompt is required");
	const prompt = args.prompt ?? "";
	const explanation = () => {
		if (!nonEmpty(args.explanation)) problems.push("explanation is required");
		return args.explanation!;
	};
	switch (args.type) {
		case "mcq": {
			const options = Array.isArray(args.options) ? args.options : [];
			if (options.length < 2 || options.some((o) => !nonEmpty(o?.text))) {
				problems.push("mcq needs at least 2 options with non-empty text");
			}
			if (!options.some((o) => o?.correct === true)) problems.push("no option is marked correct");
			const text = explanation();
			if (problems.length > 0) return { problems };
			const lengthProblem = longestIsCorrectProblem(options);
			if (lengthProblem) return { problems: [lengthProblem] };
			return {
				problems,
				item: { type: "mcq", prompt, options: options.map((o) => ({ text: o.text as string, correct: o.correct === true })), explanation: text },
			};
		}
		case "short": {
			const answers = Array.isArray(args.answers) ? args.answers : [];
			if (answers.length < 1) problems.push("short answer needs at least one key");
			problems.push(...keyProblems(answers, args.log));
			const text = explanation();
			if (PICK_PROMPT.test(prompt)) problems.push(PICK_PROBLEM);
			if (LABELLED_PROMPT.test(prompt)) problems.push(LABELLED_PROBLEM);
			if (problems.length > 0) return { problems };
			return {
				problems,
				item: {
					type: "short",
					prompt,
					answers,
					tolerance: readTolerance(args.tolerance),
					...(args.log !== undefined && { log: args.log }),
					explanation: text,
				},
			};
		}
		case "grid": {
			const item = readGrid(args, prompt, problems);
			return item ? { problems, item } : { problems };
		}
		case "order": {
			const sequence = Array.isArray(args.sequence) ? args.sequence : [];
			if (sequence.length < 3 || sequence.length > 8 || !sequence.every(nonEmpty)) {
				problems.push("order needs 3–8 non-empty items in sequence (two items are an mcq)");
			} else if (!distinct(sequence)) {
				problems.push("order items must be distinct");
			}
			const text = explanation();
			if (problems.length > 0) return { problems };
			return { problems, item: { type: "order", prompt, sequence: [...sequence], explanation: text } };
		}
		case "match": {
			const choices = Array.isArray(args.choices) ? args.choices : [];
			const items = Array.isArray(args.items) ? args.items : [];
			if (choices.length < 2 || choices.length > 5 || !choices.every(nonEmpty)) problems.push("match needs 2–5 non-empty choices");
			else if (!distinct(choices)) problems.push("match choices must be distinct");
			if (items.length < 2 || items.length > 8) problems.push("match needs 2–8 items");
			const read = items.flatMap((it, i) => {
				const at = `item ${i + 1}: `;
				if (!nonEmpty(it?.text)) {
					problems.push(`${at}text is required`);
					return [];
				}
				const answer = choices.findIndex((c) => nonEmpty(c) && typeof it.answer === "string" && c.trim() === it.answer.trim());
				if (answer < 0) {
					problems.push(`${at}answer ${JSON.stringify(it.answer)} must copy one of the choices exactly`);
					return [];
				}
				return [{ text: it.text, answer }];
			});
			if (!distinct(read.map((it) => it.text))) problems.push("match items must be distinct");
			const text = explanation();
			if (problems.length > 0) return { problems };
			return { problems, item: { type: "match", prompt, choices: [...choices], items: read, explanation: text } };
		}
		case "free":
			if (PICK_PROMPT.test(prompt)) problems.push(PICK_PROBLEM);
			if (LABELLED_PROMPT.test(prompt)) problems.push(LABELLED_PROBLEM);
			return problems.length > 0 ? { problems } : { problems, item: { type: "free", prompt } };
	}
	return { problems: [...problems, `unknown question type ${String(args.type)}`] };
}

function readParts(args: QuestionArgs, problems: string[]): PartsQuestion | undefined {
	if (!nonEmpty(args.prompt)) problems.push("prompt is required (the shared setup)");
	const raw: unknown[] = Array.isArray(args.parts) ? args.parts : [];
	if (raw.length < 2 || raw.length > MAX_PARTS) problems.push(`parts needs 2–${MAX_PARTS} sub-questions`);
	const parts: QuestionPart[] = [];
	for (const [i, entry] of raw.entries()) {
		const label = `part ${partLabel(i)}`;
		if (typeof entry !== "object" || entry === null) {
			problems.push(`${label}: must be an object {type, prompt, …}`);
			continue;
		}
		const part = entry as QuestionArgs;
		const { item, problems: partProblems } = part.type === "parts"
			? { item: undefined, problems: ["parts cannot nest; give each part its own input type"] }
			: readItem(part);
		problems.push(...partProblems.map((p) => `${label}: ${p}`));
		if (item) parts.push(item);
	}
	const written = raw.some((entry) => (entry as QuestionArgs | null)?.type === "free");
	if (written) {
		if (!nonEmpty(args.rubric)) problems.push("rubric is required when a part is free");
		if (!nonEmpty(args.modelAnswer)) problems.push("modelAnswer is required when a part is free");
	}
	if (problems.length > 0) return undefined;
	return {
		type: "parts",
		prompt: args.prompt!,
		parts,
		...(written && { rubric: args.rubric!, modelAnswer: args.modelAnswer! }),
	};
}

export function validateQuestion(args: QuestionArgs): {
	question?: Question;
	problems: string[];
} {
	const problems: string[] = [];
	let question: Question | undefined;
	if (args.type === "parts") {
		question = readParts(args, problems);
	} else {
		const { item, problems: itemProblems } = readItem(args);
		problems.push(...itemProblems);
		if (args.type === "free") {
			if (args.parts !== undefined) problems.push(`free takes no parts; for several sub-questions pose type "parts"`);
			if (!nonEmpty(args.rubric)) problems.push("rubric is required");
			if (!nonEmpty(args.modelAnswer)) problems.push("modelAnswer is required");
		}
		if (item?.type === "free") question = { ...item, rubric: args.rubric!, modelAnswer: args.modelAnswer! };
		else question = item;
	}
	if (!question || problems.length > 0) return { problems };
	repairQuestionText(question);
	return { question, problems };
}
