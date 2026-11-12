import { MQ } from "./mq.js";
import type { Question } from "../cells/question.ts";
import { repairQuestionText } from "../cells/question.ts";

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

export interface QuestionArgs {
	type?: string;
	prompt?: string;
	options?: { text?: string; correct?: boolean }[];
	answers?: string[];
	tolerance?: { abs?: number } | { rel?: number };
	log?: "e" | "2" | "10";
	explanation?: string;
	parts?: string[];
	rubric?: string;
	modelAnswer?: string;
}

const nonEmpty = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;

/** Most sub-questions one free question may split into. */
const MAX_PARTS = 6;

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

export function validateQuestion(args: QuestionArgs): {
	question?: Question;
	problems: string[];
} {
	const problems: string[] = [];
	if (!nonEmpty(args.prompt)) problems.push("prompt is required");

	if (args.type === "mcq") {
		const options = Array.isArray(args.options) ? args.options : [];
		if (options.length < 2 || options.some((o) => !nonEmpty(o?.text))) {
			problems.push("mcq needs at least 2 options with non-empty text");
		}
		if (!options.some((o) => o?.correct === true)) {
			problems.push("no option is marked correct");
		}
		if (!nonEmpty(args.explanation)) problems.push("explanation is required");
		if (problems.length === 0) {
			const lengthProblem = longestIsCorrectProblem(options);
			if (lengthProblem) problems.push(lengthProblem);
		}
	} else if (args.type === "short") {
		const answers = Array.isArray(args.answers) ? args.answers : [];
		if (answers.length < 1) problems.push("short answer needs at least one key");
		for (const a of answers) {
			const err = MQ.checkKey(a, args.log);
			if (err !== null) problems.push(`answer "${a}": ${err}`);
		}
		if (!nonEmpty(args.explanation)) problems.push("explanation is required");
	} else if (args.type === "free") {
		if (!nonEmpty(args.rubric)) problems.push("rubric is required");
		if (!nonEmpty(args.modelAnswer)) problems.push("modelAnswer is required");
		if (args.parts !== undefined) {
			const parts: unknown[] = Array.isArray(args.parts) ? args.parts : [];
			if (parts.length < 2 || parts.length > MAX_PARTS || !parts.every(nonEmpty)) {
				problems.push(`parts, when given, must be 2–${MAX_PARTS} non-empty strings`);
			}
		}
	} else {
		problems.push(`unknown question type ${String(args.type)}`);
	}

	if (problems.length > 0) return { problems };
	const rawTol = args.tolerance as { abs?: number; rel?: number } | undefined;
	const tolerance =
		rawTol === undefined
			? undefined
			: typeof rawTol.abs === "number"
				? { abs: rawTol.abs }
				: typeof rawTol.rel === "number"
					? { rel: rawTol.rel }
					: undefined;
	const question: Question =
		args.type === "mcq"
			? {
					type: "mcq",
					prompt: args.prompt!,
					options: args.options!.map((o) => ({ text: o.text as string, correct: o.correct === true })),
					explanation: args.explanation!,
				}
			: args.type === "short"
				? {
						type: "short",
						prompt: args.prompt!,
						answers: args.answers!,
					tolerance,
						explanation: args.explanation!,
					}
				: {
						type: "free",
						prompt: args.prompt!,
						...(args.parts !== undefined && { parts: args.parts }),
						rubric: args.rubric!,
						modelAnswer: args.modelAnswer!,
					};
	repairQuestionText(question);
	return { question, problems };
}
