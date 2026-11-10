import { MQ } from "./mq.js";
import type { Question } from "../cells/question.ts";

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
	rubric?: string;
	modelAnswer?: string;
}

const nonEmpty = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;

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
						rubric: args.rubric!,
						modelAnswer: args.modelAnswer!,
					};
	return { question, problems };
}
