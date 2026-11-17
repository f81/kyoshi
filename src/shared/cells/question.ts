/** Practice question cell posed by the examiner: one input (mcq, short, grid,
 * order, match, free) or a `parts` check of several. */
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

/** One grid cell: an input graded like a short answer, or a value shown filled in. */
export type GridCell = { answers: string[] } | { given: string };

/** Several values answered together: a bracketed vector or matrix, or a ruled
 * table with row and/or column labels (labelled values, a table to complete). */
export type GridQuestion = {
	type: "grid";
	prompt: string;
	layout: "matrix" | "table";
	rows: GridCell[][];
	rowLabels?: string[];
	colLabels?: string[];
	tolerance?: { abs: number } | { rel: number };
	log?: "e" | "2" | "10";
	explanation: string;
};

/** Items the learner arranges; `sequence` holds them in their correct order. */
export type OrderQuestion = { type: "order"; prompt: string; sequence: string[]; explanation: string };

/** Each item takes one of the shared `choices`; `answer` indexes its correct choice. */
export type MatchQuestion = {
	type: "match";
	prompt: string;
	choices: string[];
	items: { text: string; answer: number }[];
	explanation: string;
};

/** An input graded on submit against its own key. */
export type AutoItem = McqQuestion | ShortQuestion | GridQuestion | OrderQuestion | MatchQuestion;

export type FreeQuestion = { type: "free"; prompt: string; rubric: string; modelAnswer: string };

/** A sub-question of a `parts` check. Auto-graded parts carry their own key and
 * explanation; a written part is only its prompt (the check holds the rubric). */
export type QuestionPart = AutoItem | { type: "free"; prompt: string };

/** One check of 2–6 sub-questions under a shared setup, each with the input its
 * answer needs. `rubric` and `modelAnswer` cover the written parts and exist iff one is written. */
export type PartsQuestion = {
	type: "parts";
	prompt: string;
	parts: QuestionPart[];
	rubric?: string;
	modelAnswer?: string;
};

export type Question = AutoItem | FreeQuestion | PartsQuestion;

/** What the learner submits for one input. A grid sends one string per cell
 * (given cells ignored), an order the item indexes as arranged, a match one
 * choice index per item (`null` when left unmatched). */
export type InputAnswer =
	| { type: "mcq"; selected: number[] }
	| { type: "short"; input: string }
	| { type: "grid"; inputs: string[][] }
	| { type: "order"; order: number[] }
	| { type: "match"; selected: (number | null)[] }
	| { type: "free"; text: string };

/** Payload of the response route: one answer, or one per part of a `parts` check. */
export type QuestionAnswer = InputAnswer | { type: "parts"; answers: InputAnswer[] };

export type Verdict = "correct" | "partial" | "incorrect";
export type Feedback = { verdict: Verdict; markdown: string };

/** A graded auto input; `correct` means fully right. A grid marks every cell
 * (given cells count as right); order and match marks follow from the key. */
export type AutoResponse =
	| { type: "mcq"; selected: number[]; correct: boolean }
	| { type: "short"; input: string; correct: boolean }
	| { type: "grid"; inputs: string[][]; marks: boolean[][]; correct: boolean }
	| { type: "order"; order: number[]; correct: boolean }
	| { type: "match"; selected: (number | null)[]; correct: boolean };

/** A graded input: auto inputs on submit; written text waits for `grade_response`. */
export type PartResponse = AutoResponse | { type: "free"; text: string };

export type QuestionResponse =
	| (AutoResponse & { at: string })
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

export function isInputCell(cell: GridCell): cell is { answers: string[] } {
	return "answers" in cell;
}

/** Whether a `parts` check has a written part, so the teacher grades the check. */
export function hasWrittenPart(q: PartsQuestion): boolean {
	return q.parts.some((part) => part.type === "free");
}

/** Verdict of one auto-graded answer. Grids and matches are marked per cell or
 * item, so a mix of right and wrong is partial; other inputs are right or wrong. */
export function autoVerdict(item: AutoItem, r: AutoResponse): Verdict {
	if (r.correct) return "correct";
	let anyRight = false;
	if (item.type === "grid" && r.type === "grid") {
		anyRight = item.rows.some((row, i) => row.some((cell, j) => isInputCell(cell) && r.marks[i]?.[j] === true));
	} else if (item.type === "match" && r.type === "match") {
		anyRight = item.items.some((it, i) => r.selected[i] === it.answer);
	}
	return anyRight ? "partial" : "incorrect";
}

/** Overall verdict of an answered `parts` check: the teacher's when a part is
 * written (`undefined` until graded), otherwise from the auto-graded parts. */
export function partsVerdict(q: PartsQuestion, r: Extract<QuestionResponse, { type: "parts" }>): Verdict | undefined {
	if (hasWrittenPart(q)) return r.feedback?.verdict;
	const verdicts = r.answers.map((a, i) => {
		const part = q.parts[i];
		return a.type === "free" || part === undefined || part.type === "free" ? "incorrect" : autoVerdict(part, a);
	});
	if (verdicts.every((v) => v === "correct")) return "correct";
	return verdicts.every((v) => v === "incorrect") ? "incorrect" : "partial";
}

/** A match as the select-all mcq a blind solver can check: one option per
 * item–choice pairing, the key's pairings marked correct. */
function matchAsMcq(q: MatchQuestion): McqQuestion {
	const choices = q.choices.map((c) => `"${c}"`).join(", ");
	return {
		type: "mcq",
		prompt: `${q.prompt}\n\nEvery item below takes exactly one of the choices ${choices}. Each option pairs one item with one choice; select every correct pairing.`,
		options: q.items.flatMap((item) => q.choices.map((choice, j) => ({ text: `${item.text} → ${choice}`, correct: item.answer === j }))),
		explanation: q.explanation,
	};
}

/** Every pick the question publishes, as a standalone mcq for the blind
 * verifier: mcq items as they are, a match as its pairings; a part is read
 * after the check's shared setup. */
export function mcqItems(q: Question): { label?: string; mcq: McqQuestion }[] {
	if (q.type === "mcq") return [{ mcq: q }];
	if (q.type === "match") return [{ mcq: matchAsMcq(q) }];
	if (q.type !== "parts") return [];
	return q.parts.flatMap((part, i) => {
		const prompt = `${q.prompt}\n\n${part.prompt}`;
		if (part.type === "mcq") return [{ label: partLabel(i), mcq: { ...part, prompt } }];
		if (part.type === "match") return [{ label: partLabel(i), mcq: matchAsMcq({ ...part, prompt }) }];
		return [];
	});
}

/** Repairs doubly-escaped newlines in the question's display text. Answer keys
 * are left alone: they are graded literally, never rendered. */
export function repairQuestionText(q: Question | QuestionPart): void {
	const repairAll = (texts: string[]) => texts.map(repairEscapedNewlines);
	q.prompt = repairEscapedNewlines(q.prompt);
	switch (q.type) {
		case "mcq":
			for (const option of q.options) option.text = repairEscapedNewlines(option.text);
			q.explanation = repairEscapedNewlines(q.explanation);
			break;
		case "short":
			q.explanation = repairEscapedNewlines(q.explanation);
			break;
		case "grid":
			for (const row of q.rows) for (const cell of row) if (!isInputCell(cell)) cell.given = repairEscapedNewlines(cell.given);
			if (q.rowLabels) q.rowLabels = repairAll(q.rowLabels);
			if (q.colLabels) q.colLabels = repairAll(q.colLabels);
			q.explanation = repairEscapedNewlines(q.explanation);
			break;
		case "order":
			q.sequence = repairAll(q.sequence);
			q.explanation = repairEscapedNewlines(q.explanation);
			break;
		case "match":
			q.choices = repairAll(q.choices);
			for (const item of q.items) item.text = repairEscapedNewlines(item.text);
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

/** A Markdown table cell: newlines folded, pipes escaped. */
function tableCell(text: string): string {
	return text.replace(/\n+/g, " ").replace(/\|/g, "\\|");
}

/** The grid's key as a Markdown table: row labels (or numbers) down the side,
 * column labels (or numbers) across, keys in code, given values as written. */
function gridKeyTable(q: GridQuestion): string[] {
	const width = q.rows[0]?.length ?? 0;
	const head = q.colLabels ?? Array.from({ length: width }, (_, j) => `${j + 1}`);
	return [
		`| | ${head.map(tableCell).join(" | ")} |`,
		`|---|${"---|".repeat(width)}`,
		...q.rows.map((row, i) => {
			const cells = row.map((cell) => (isInputCell(cell) ? cell.answers.map((a) => `\`${tableCell(a)}\``).join(" or ") : tableCell(cell.given)));
			return `| ${tableCell(q.rowLabels?.[i] ?? `${i + 1}`)} | ${cells.join(" | ")} |`;
		}),
	];
}

/** The key of an auto-graded item, then its explanation. */
function keyLines(item: AutoItem): string[] {
	let key: string[];
	switch (item.type) {
		case "mcq":
			key = item.options.map((o) => `- [${o.correct ? "x" : " "}] ${o.text}`);
			break;
		case "short":
			key = [`answer: ${item.answers.join(", ")}`];
			break;
		case "grid":
			key = gridKeyTable(item);
			break;
		case "order":
			key = item.sequence.map((s, i) => `${i + 1}. ${s}`);
			break;
		case "match":
			key = item.items.map((it) => `- ${it.text} → **${item.choices[it.answer]}**`);
	}
	return [...key, ``, ...callout("explanation", "", item.explanation.split("\n")), ``];
}

const VERDICT_TEXT: Record<Verdict, string> = { correct: "correct", partial: "partly correct", incorrect: "incorrect" };

/** What the learner gave for an auto input, as one line. */
function givenText(item: Question | QuestionPart, a: AutoResponse): string {
	switch (a.type) {
		case "mcq":
			return a.selected.map((i) => (item.type === "mcq" ? item.options[i]?.text : undefined) ?? `#${i}`).join("; ");
		case "short":
			return a.input;
		case "grid": {
			if (item.type !== "grid") return "";
			const input = (i: number, j: number) => (a.inputs[i]?.[j] ?? "").trim();
			if (!item.rows.some((row, i) => row.some((cell, j) => isInputCell(cell) && input(i, j) !== ""))) return "";
			return `[${item.rows.map((row, i) => row.map((cell, j) => (isInputCell(cell) ? input(i, j) || "_" : cell.given)).join(", ")).join("; ")}]`;
		}
		case "order":
			return a.order.map((i) => (item.type === "order" ? item.sequence[i] : undefined) ?? `#${i}`).join(" → ");
		case "match":
			if (item.type !== "match" || a.selected.every((s) => s === null)) return "";
			return item.items.map((it, i) => `${it.text} → ${item.choices[a.selected[i] ?? -1] ?? "_"}`).join("; ");
	}
}

function answerSummary(item: Question | QuestionPart, a: PartResponse): string {
	if (a.type === "free") return a.text.trim() || "_No answer._";
	const verdict = item.type === a.type ? autoVerdict(item as AutoItem, a) : a.correct ? "correct" : "incorrect";
	return `${givenText(item, a).trim() || "_No answer._"} — ${VERDICT_TEXT[verdict]}`;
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
	revisable: {
		field: "question.prompt",
		get: (cell) => cell.question.prompt,
		set: (cell, prompt) => ({ ...cell, question: { ...cell.question, prompt } }),
	},
	toMarkdown(cell, { number }) {
		const q = cell.question;
		const lines: string[] = [`## Q${number}`, ``, q.prompt, ``];
		if (q.type === "parts") {
			for (const [i, part] of q.parts.entries()) {
				lines.push(`**${partLabel(i)}** ${part.prompt}`, ``);
				if (part.type !== "free") lines.push(...keyLines(part));
			}
		} else if (q.type !== "free") {
			lines.push(...keyLines(q));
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
