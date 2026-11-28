/** Deck format helpers (browser-safe): grouping a notebook's cells into slides,
 * a slide's answer status, and the size limits `show_slide` enforces. */
import type { PromptCell } from "./cells/prompt.ts";
import { autoVerdict, partsVerdict, type QuestionCell, type Verdict } from "./cells/question.ts";
import type { SlideCell } from "./cells/slide.ts";
import type { Cell } from "./types.ts";

export interface Slide {
	slide: SlideCell;
	/** The learner's question this slide answers ("You asked"). */
	asked?: PromptCell;
	/** Cells shown under the slide body: its check, diagrams, answer feedback. */
	cells: Cell[];
}

/** Top-level cells as slides. A slide cell starts a slide and owns the cells after it
 * up to the next slide. Prompt cells become the "You asked" chip of the next slide;
 * cells before the first slide that are not prompts are dropped (a deck never has them). */
export function groupSlides(cells: Cell[]): Slide[] {
	const slides: Slide[] = [];
	let asked: PromptCell | undefined;
	for (const cell of cells) {
		if (cell.parentId) continue;
		if (cell.kind === "slide") {
			slides.push({ slide: cell, ...(asked ? { asked } : {}), cells: [] });
			asked = undefined;
		} else if (cell.kind === "prompt") {
			asked = cell;
		} else if (asked === undefined) {
			slides.at(-1)?.cells.push(cell);
		}
	}
	return slides;
}

export type SlideStatus = "plain" | "open" | "correct" | "partial" | "incorrect" | "pending";

function questionVerdict(cell: QuestionCell): Verdict | "open" | "pending" {
	const { question: q, response: r } = cell;
	if (!r) return "open";
	if (q.type === "parts" && r.type === "parts") return partsVerdict(q, r) ?? "pending";
	if (r.type === "free" || r.type === "parts") return r.feedback?.verdict ?? "pending";
	if (q.type === "free" || q.type === "parts" || q.type !== r.type) return "pending";
	return autoVerdict(q, r);
}

/** A slide's state for the progress bar and the Continue/Skip button: `open` while any
 * check is unanswered, else the latest check's verdict (`pending` until written work is graded). */
export function slideStatus(slide: Slide): SlideStatus {
	const questions = slide.cells.filter((c): c is QuestionCell => c.kind === "question");
	if (questions.length === 0) return "plain";
	const verdicts = questions.map(questionVerdict);
	if (verdicts.includes("open")) return "open";
	return verdicts.at(-1)!;
}

export const SLIDE_LIMITS = { title: 60, words: 120, diagrams: 1, displayMath: 1 } as const;

/** Prose words, fenced blocks and display-math blocks of a slide body. */
export function measureSlide(body: string): { words: number; diagrams: number; fences: number; displayMath: number } {
	let words = 0;
	let diagrams = 0;
	let fences = 0;
	let displayMath = 0;
	let fence: string | null = null;
	let inMath = false;
	for (const line of body.split("\n")) {
		const trimmed = line.trim();
		if (fence !== null) {
			if (trimmed.startsWith(fence)) fence = null;
			continue;
		}
		const open = /^(`{3,}|~{3,})\s*([\w-]*)/.exec(trimmed);
		if (open) {
			fence = open[1];
			fences++;
			if (open[2] === "mermaid") diagrams++;
			continue;
		}
		if (inMath) {
			if (trimmed.endsWith("$$")) inMath = false;
			continue;
		}
		if (trimmed.startsWith("$$")) {
			displayMath++;
			if (!(trimmed.length > 2 && trimmed.endsWith("$$"))) inMath = true;
			continue;
		}
		const prose = trimmed.replace(/\$[^$]*\$/g, " x ").replace(/^>\s*\[![^\]]*\]/, "").replace(/[#>*_`|-]/g, " ");
		words += prose.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
	}
	return { words, diagrams, fences, displayMath };
}

/** Problems with a slide's title and body; empty when it can be shown. */
export function validateSlide(args: { title?: unknown; body?: unknown }): string[] {
	const problems: string[] = [];
	const title = typeof args.title === "string" ? args.title.trim() : "";
	const body = typeof args.body === "string" ? args.body.trim() : "";
	if (!title) problems.push("title is required");
	else if (title.length > SLIDE_LIMITS.title) problems.push(`title is ${title.length} characters; keep it under ${SLIDE_LIMITS.title}`);
	if (!body) {
		problems.push("body is required");
		return problems;
	}
	const size = measureSlide(body);
	if (size.words > SLIDE_LIMITS.words) problems.push(`body has ${size.words} words of prose; a slide holds at most ${SLIDE_LIMITS.words}`);
	if (size.diagrams > SLIDE_LIMITS.diagrams) problems.push(`body has ${size.diagrams} diagrams; a slide holds at most one`);
	if (size.displayMath > SLIDE_LIMITS.displayMath) problems.push(`body has ${size.displayMath} display-math blocks; a slide holds at most one`);
	return problems;
}
