/** Practice question cell (mcq / short / free / parts) posed by the examiner. */
import type { CellBase } from "../types.ts";
import type { CellModel } from "./index.ts";
import { callout, repairEscapedNewlines } from "./markdown.ts";

export type McqQuestion = {
	type: "mcq";
	prompt: string;
	options: { text: string; correct: boolean }[];
	explanation: string;
};

export type ShortQuestion = {
	type: "short";
	prompt: string;
	answers: string[];
	tolerance?: { abs: number } | { rel: number };
	log?: "e" | "2" | "10";
	explanation: string;
};

export type FreeQuestion = { type: "free"; prompt: string; rubric: string; modelAnswer: string };

/** A sub-question of a `parts` check. Picks and values carry their own key and
 * explanation; a written part is only its prompt (the check holds the rubric). */
export type QuestionPart = McqQuestion | ShortQuestion | { type: "free"; prompt: string };

/** One check of 2–6 sub-questions under a shared setup, each with the input its
 * answer needs. `rubric` and `modelAnswer` cover the written parts and exist iff one is written. */
export type PartsQuestion = {
	type: "parts";
	prompt: string;
	parts: QuestionPart[];
	rubric?: string;
	modelAnswer?: string;
};

export type Question = McqQuestion | ShortQuestion | FreeQuestion | PartsQuestion;

/** What the learner submits for one input. */
export type InputAnswer =
	| { type: "mcq"; selected: number[] }
	| { type: "short"; input: string }
	| { type: "free"; text: string };

/** Payload of the response route: one answer, or one per part of a `parts` check. */
export type QuestionAnswer = InputAnswer | { type: "parts"; answers: InputAnswer[] };

export type Verdict = "correct" | "partial" | "incorrect";
export type Feedback = { verdict: Verdict; markdown: string };

/** A graded input: picks and values are graded on submit; written text waits for `grade_response`. */
export type PartResponse =
	| { type: "mcq"; selected: number[]; correct: boolean }
	| { type: "short"; input: string; correct: boolean }
	| { type: "free"; text: string };

export type QuestionResponse =
	| { type: "mcq"; selected: number[]; correct: boolean; at: string }
	| { type: "short"; input: string; correct: boolean; at: string }
	| { type: "free"; text: string; at: string; feedback?: Feedback }
	| { type: "parts"; answers: PartResponse[]; at: string; feedback?: Feedback };

export interface QuestionCell extends CellBase {
	kind: "question";
	question: Question;
	response?: QuestionResponse;
}

/** `(a)`, `(b)`, … label of the part at `index`. */
export function partLabel(index: number): string {
	return `(${String.fromCharCode(97 + index)})`;
}

/** Whether a `parts` check has a written part, so the teacher grades the check. */
export function hasWrittenPart(q: PartsQuestion): boolean {
	return q.parts.some((part) => part.type === "free");
}

/** Overall verdict of an answered `parts` check: the teacher's when a part is
 * written (`undefined` until graded), otherwise from the auto-graded parts. */
export function partsVerdict(q: PartsQuestion, r: Extract<QuestionResponse, { type: "parts" }>): Verdict | undefined {
	if (hasWrittenPart(q)) return r.feedback?.verdict;
	const right = r.answers.filter((a) => a.type !== "free" && a.correct).length;
	return right === r.answers.length ? "correct" : right === 0 ? "incorrect" : "partial";
}

/** Every multiple-choice item a question publishes, as a standalone mcq for the
 * blind verifier; an mcq part is read after the check's shared setup. */
export function mcqItems(q: Question): { label?: string; mcq: McqQuestion }[] {
	if (q.type === "mcq") return [{ mcq: q }];
	if (q.type !== "parts") return [];
	return q.parts.flatMap((part, i) =>
		part.type === "mcq" ? [{ label: partLabel(i), mcq: { ...part, prompt: `${q.prompt}\n\n${part.prompt}` } }] : [],
	);
}

/** Repairs doubly-escaped newlines in the question's display text. Answer keys
 * are left alone: they are graded literally, never rendered. */
export function repairQuestionText(q: Question | QuestionPart): void {
	q.prompt = repairEscapedNewlines(q.prompt);
	switch (q.type) {
		case "mcq":
			for (const option of q.options) option.text = repairEscapedNewlines(option.text);
			q.explanation = repairEscapedNewlines(q.explanation);
			break;
		case "short":
			q.explanation = repairEscapedNewlines(q.explanation);
			break;
		case "free":
			if ("rubric" in q) {
				q.rubric = repairEscapedNewlines(q.rubric);
				q.modelAnswer = repairEscapedNewlines(q.modelAnswer);
			}
			break;
		case "parts":
			for (const part of q.parts) repairQuestionText(part);
			if (q.rubric !== undefined) q.rubric = repairEscapedNewlines(q.rubric);
			if (q.modelAnswer !== undefined) q.modelAnswer = repairEscapedNewlines(q.modelAnswer);
	}
}

/** Load-time repair for notebooks written before the tool path stopped
 * leaking `\n` artifacts: text fields of the question and of its feedback. */
export function repairQuestionCell(cell: QuestionCell): void {
	repairQuestionText(cell.question);
	const r = cell.response;
	if ((r?.type === "free" || r?.type === "parts") && r.feedback) {
		r.feedback.markdown = repairEscapedNewlines(r.feedback.markdown);
	}
}

/** Upgrades a written question saved with string `parts` (before parts could
 * hold picks and values) into a `parts` check of written parts, splitting its
 * joined answer back per part. An answer that no longer splits keeps the single
 * written form, with the parts listed in the prompt. */
export function upgradeLegacyParts(cell: QuestionCell): void {
	const q = cell.question as Question & { parts?: unknown };
	if (q.type !== "free" || !Array.isArray(q.parts)) return;
	const parts = q.parts.map(String);
	const { rubric, modelAnswer } = q;
	const r = cell.response;
	const answers = r?.type === "free" ? splitLegacyAnswers(parts, r.text) : parts.length > 0 ? [] : null;
	if (answers === null) {
		const prompt = [q.prompt, ...parts.map((part, i) => `**${partLabel(i)}** ${part}`)].join("\n\n");
		cell.question = { type: "free", prompt, rubric, modelAnswer };
		return;
	}
	cell.question = { type: "parts", prompt: q.prompt, parts: parts.map((prompt) => ({ type: "free", prompt })), rubric, modelAnswer };
	if (r?.type === "free") {
		cell.response = { type: "parts", answers: answers.map((text) => ({ type: "free", text })), at: r.at, ...(r.feedback && { feedback: r.feedback }) };
	}
}

/** Inverse of the former join: `**(a)** <part>\n\n<answer>` blocks separated by
 * blank lines, `_No answer._` for a blank part; `null` when the text does not match. */
function splitLegacyAnswers(parts: string[], text: string): string[] | null {
	const heads = parts.map((part, i) => `**${partLabel(i)}** ${part}\n\n`);
	if (heads.length === 0 || !text.startsWith(heads[0]!)) return null;
	const answers: string[] = [];
	let start = heads[0]!.length;
	for (let i = 1; i <= heads.length; i++) {
		const end = i < heads.length ? text.indexOf(`\n\n${heads[i]}`, start) : text.length;
		if (end < 0) return null;
		const answer = text.slice(start, end);
		answers.push(answer === "_No answer._" ? "" : answer);
		start = end + 2 + (heads[i]?.length ?? 0);
	}
	return answers;
}

/** Options or accepted answers of an auto-graded item, then its explanation. */
function keyLines(item: McqQuestion | ShortQuestion): string[] {
	const key = item.type === "mcq"
		? item.options.map((o) => `- [${o.correct ? "x" : " "}] ${o.text}`)
		: [`answer: ${item.answers.join(", ")}`];
	return [...key, ``, ...callout("explanation", "", item.explanation.split("\n")), ``];
}

function answerSummary(item: Question | QuestionPart, a: PartResponse): string {
	if (a.type === "free") return a.text.trim() || "_No answer._";
	const given = a.type === "mcq"
		? a.selected.map((i) => (item.type === "mcq" ? item.options[i]?.text : undefined) ?? `#${i}`).join("; ")
		: a.input;
	return `${given.trim() || "_No answer._"} — ${a.correct ? "correct" : "incorrect"}`;
}

function responseSummary(cell: QuestionCell): string {
	const q = cell.question;
	const r = cell.response;
	if (!r) return "";
	if (r.type !== "parts") return answerSummary(q, r);
	const parts = q.type === "parts" ? q.parts : [];
	return r.answers.map((a, i) => `**${partLabel(i)}** ${answerSummary(parts[i] ?? q, a)}`).join("\n\n");
}

export const questionModel: CellModel<QuestionCell> = {
	numbered: true,
	sourceText: (cell) => {
		const q = cell.question;
		if (q.type !== "parts") return q.prompt;
		return [q.prompt, ...q.parts.map((part, i) => `**${partLabel(i)}** ${part.prompt}`)].join("\n\n");
	},
	toMarkdown(cell, { number }) {
		const q = cell.question;
		const lines: string[] = [`## Q${number}`, ``, q.prompt, ``];
		if (q.type === "mcq" || q.type === "short") lines.push(...keyLines(q));
		if (q.type === "parts") {
			for (const [i, part] of q.parts.entries()) {
				lines.push(`**${partLabel(i)}** ${part.prompt}`, ``);
				if (part.type !== "free") lines.push(...keyLines(part));
			}
		}
		const modelAnswer = q.type === "free" || q.type === "parts" ? q.modelAnswer : undefined;
		if (modelAnswer !== undefined) lines.push(...callout("example", "Model answer", modelAnswer.split("\n"), true), ``);
		if (cell.response) {
			lines.push(...callout("note", "Your answer", responseSummary(cell).split("\n")), ``);
		}
		return lines;
	},
	outline: (cell) => [
		{ level: 2, kind: "question", text: `Q · ${cell.question.prompt.slice(0, 50)}`, anchor: `cell-${cell.id}` },
	],
};
