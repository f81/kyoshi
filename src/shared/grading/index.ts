import { MQ } from "./mq.js";
import {
	partLabel,
	repairQuestionText,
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

/** Grades one input against its item; `undefined` when the payload does not fit it. */
function gradeInput(id: string, item: QuestionPart, answer: InputAnswer | undefined): PartResponse | undefined {
	if (answer?.type !== item.type) return undefined;
	if (item.type === "mcq" && answer.type === "mcq") {
		const { selected } = answer;
		const valid = Array.isArray(selected) && selected.every((i) => Number.isInteger(i) && i >= 0 && i < item.options.length);
		return valid ? { type: "mcq", selected, correct: gradeMcq(item, selected) } : undefined;
	}
	if (item.type === "short" && answer.type === "short") {
		if (typeof answer.input !== "string") return undefined;
		return { type: "short", input: answer.input, correct: answer.input.trim() !== "" && gradeShort(id, item, answer.input) };
	}
	return answer.type === "free" && typeof answer.text === "string" ? { type: "free", text: answer.text } : undefined;
}

/** Grades a submission: picks and values against their keys, written text
 * stored for the teacher. `undefined` when the payload does not fit the question. */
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
	/** parts only: the sub-questions, each `{type: "mcq" | "short" | "free", prompt, …}`. */
	parts?: QuestionArgs[];
	rubric?: string;
	modelAnswer?: string;
}

const nonEmpty = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;

/** Most sub-questions one parts check may hold. */
const MAX_PARTS = 6;

/** "Which of these …" asks for a pick among items the question names. */
const PICK_PROMPT = /\bwhich\s+(?:\w+\s+)?of\s+(?:these|those|the\s+following)\b/i;

const PICK_PROBLEM =
	`the prompt asks the learner to pick from listed items ("which of these …") but makes them type the pick; ` +
	`make the pick an mcq (mark every correct option for select-all), and if the reasoning must be written too, ` +
	`pose a parts question: the mcq part, then a free part asking why`;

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

/** Validates one mcq, short, or free item. A free item is read as its prompt
 * only; the caller requires the rubric and model answer where they live. */
function readItem(args: QuestionArgs): { item?: QuestionPart; problems: string[] } {
	const problems: string[] = [];
	if (!nonEmpty(args.prompt)) problems.push("prompt is required");
	const prompt = args.prompt ?? "";
	if (args.type === "mcq") {
		const options = Array.isArray(args.options) ? args.options : [];
		if (options.length < 2 || options.some((o) => !nonEmpty(o?.text))) {
			problems.push("mcq needs at least 2 options with non-empty text");
		}
		if (!options.some((o) => o?.correct === true)) problems.push("no option is marked correct");
		if (!nonEmpty(args.explanation)) problems.push("explanation is required");
		if (problems.length > 0) return { problems };
		const lengthProblem = longestIsCorrectProblem(options);
		if (lengthProblem) return { problems: [lengthProblem] };
		return {
			problems,
			item: {
				type: "mcq",
				prompt,
				options: options.map((o) => ({ text: o.text as string, correct: o.correct === true })),
				explanation: args.explanation!,
			},
		};
	}
	if (args.type === "short") {
		const answers = Array.isArray(args.answers) ? args.answers : [];
		if (answers.length < 1) problems.push("short answer needs at least one key");
		for (const a of answers) {
			const err = MQ.checkKey(a, args.log);
			if (err !== null) problems.push(`answer "${a}": ${err}`);
		}
		if (!nonEmpty(args.explanation)) problems.push("explanation is required");
		if (PICK_PROMPT.test(prompt)) problems.push(PICK_PROBLEM);
		if (problems.length > 0) return { problems };
		return {
			problems,
			item: {
				type: "short",
				prompt,
				answers,
				tolerance: readTolerance(args.tolerance),
				...(args.log !== undefined && { log: args.log }),
				explanation: args.explanation!,
			},
		};
	}
	if (args.type === "free") {
		if (PICK_PROMPT.test(prompt)) problems.push(PICK_PROBLEM);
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
		const { item, problems: partProblems } =
			part.type === "parts" ? { item: undefined, problems: ["parts cannot nest; use mcq, short or free"] } : readItem(part);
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
