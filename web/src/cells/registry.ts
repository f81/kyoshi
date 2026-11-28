/**
 * Cell kinds — rendering half. Each kind has a folder `./<kind>/` holding its
 * view component and its CSS (imported by the view). Kind-agnostic chrome
 * (frame, toolbar, threads, activity line) lives in this directory and
 * `./cells.css`. See `src/shared/cells/index.ts` for the full "adding a kind"
 * checklist.
 */
import type { ComponentType } from "react";
import type { CellKind, CellOf } from "@shared/cells";
import type { Cell } from "@shared/types";
import { ContentView } from "./content/ContentView";
import { PromptView } from "./prompt/PromptView";
import { QuestionView } from "./question/QuestionView";
import { SlideView } from "./slide/SlideView";
import { TensorView } from "./tensor/TensorView";

export interface CellViewProps<C extends Cell> {
	cell: C;
	/** 1-based top-level index; render it with `<CellNumber>` (undefined in threads). */
	number?: number;
	/** Error of the cell's turn, when it failed (shown by kinds that care). */
	turnError?: string;
}

export const cellViews: { [K in CellKind]: ComponentType<CellViewProps<CellOf<K>>> } = {
	prompt: PromptView,
	content: ContentView,
	question: QuestionView,
	tensor: TensorView,
	slide: SlideView,
};

/** The view for `cell`'s kind (TS can't correlate the indexed lookup itself). */
export function viewOf<C extends Cell>(cell: C): ComponentType<CellViewProps<C>> {
	return cellViews[cell.kind] as unknown as ComponentType<CellViewProps<C>>;
}
