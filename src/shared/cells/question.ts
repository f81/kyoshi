/** Practice question cell (mcq / short / free) posed by the examiner. */
import type { CellBase } from "../types.ts";
import type { CellModel } from "./index.ts";
import { callout, repairEscapedNewlines } from "./markdown.ts";

export type Question =
	| {
			type: "mcq";
			prompt: string;
			options: { text: string; correct: boolean }[];
			explanation: string;
	  }
	| {
			type: "short";
			prompt: string;
			answers: string[];
			tolerance?: { abs: number } | { rel: number };
			log?: "e" | "2" | "10";
			explanation: string;
	  }
	| {
			type: "free";
			prompt: string;
			/** Sub-questions answered in separate fields; absent for a single answer. */
			parts?: string[];
			rubric: string;
			modelAnswer: string;
	  };

/** `(a)`, `(b)`, … label of the free-question part at `index`. */
export function partLabel(index: number): string {
	return `(${String.fromCharCode(97 + index)})`;
}

/** One Markdown answer from per-part answers, each under its labelled part, so
 * grading, export and the agent's answer message read a single text. */
export function joinPartAnswers(parts: string[], answers: string[]): string {
	return parts
		.map((part, i) => `**${partLabel(i)}** ${part}\n\n${answers[i]?.trim() || "_No answer._"}`)
		.join("\n\n");
}

export type QuestionResponse =
	| { type: "mcq"; selected: number[]; correct: boolean; at: string }
	| { type: "short"; input: string; correct: boolean; at: string }
	| {
			type: "free";
			text: string;
			at: string;
			feedback?: { verdict: "correct" | "partial" | "incorrect"; markdown: string };
	  };

export interface QuestionCell extends CellBase {
	kind: "question";
	question: Question;
	response?: QuestionResponse;
}

/** Repairs doubly-escaped newlines in the question's display text. Answer keys
 * are left alone: they are graded literally, never rendered. */
export function repairQuestionText(q: Question): void {
	q.prompt = repairEscapedNewlines(q.prompt);
	if (q.type === "mcq") {
		for (const option of q.options) option.text = repairEscapedNewlines(option.text);
		q.explanation = repairEscapedNewlines(q.explanation);
	} else if (q.type === "short") {
		q.explanation = repairEscapedNewlines(q.explanation);
	} else {
		if (q.parts) q.parts = q.parts.map(repairEscapedNewlines);
		q.rubric = repairEscapedNewlines(q.rubric);
		q.modelAnswer = repairEscapedNewlines(q.modelAnswer);
	}
}

/** Load-time repair for notebooks written before the tool path stopped
 * leaking `\n` artifacts: text fields of the question and of its feedback. */
export function repairQuestionCell(cell: QuestionCell): void {
	repairQuestionText(cell.question);
	if (cell.response?.type === "free" && cell.response.feedback) {
		cell.response.feedback.markdown = repairEscapedNewlines(cell.response.feedback.markdown);
	}
}

function responseSummary(cell: QuestionCell): string {
	const r = cell.response;
	if (!r) return "";
	if (r.type === "mcq") {
		const opts = cell.question.type === "mcq" ? cell.question.options : [];
		const chosen = r.selected.map((i) => opts[i]?.text ?? `#${i}`).join("; ");
		return `${chosen} — ${r.correct ? "correct" : "incorrect"}`;
	}
	if (r.type === "short") return `${r.input} — ${r.correct ? "correct" : "incorrect"}`;
	return r.text;
}

export const questionModel: CellModel<QuestionCell> = {
	numbered: true,
	sourceText: (cell) => cell.question.prompt,
	toMarkdown(cell, { number }) {
		const q = cell.question;
		const lines: string[] = [`## Q${number}`, ``, q.prompt, ``];
		if (q.type === "mcq") {
			for (const opt of q.options) lines.push(`- [${opt.correct ? "x" : " "}] ${opt.text}`);
			lines.push(``, ...callout("explanation", "", q.explanation.split("\n")), ``);
		} else if (q.type === "short") {
			lines.push(
				`answer: ${q.answers.join(", ")}`,
				``,
				...callout("explanation", "", q.explanation.split("\n")),
				``,
			);
		} else {
			for (const [i, part] of (q.parts ?? []).entries()) lines.push(`**${partLabel(i)}** ${part}`, ``);
			lines.push(...callout("example", "Model answer", q.modelAnswer.split("\n"), true), ``);
		}
		if (cell.response) {
			lines.push(...callout("note", "Your answer", responseSummary(cell).split("\n")), ``);
		}
		return lines;
	},
	outline: (cell) => [
		{ level: 2, kind: "question", text: `Q · ${cell.question.prompt.slice(0, 50)}`, anchor: `cell-${cell.id}` },
	],
};
