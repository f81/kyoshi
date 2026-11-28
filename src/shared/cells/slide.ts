/** Slide cell: one short step of a deck, shown alone with its check. The teacher
 * creates it with `show_slide`; questions, diagrams and answer feedback that
 * follow it in the notebook belong to it (see `../deck.ts`). */
import type { CellBase } from "../types.ts";
import type { CellModel } from "./index.ts";

export interface SlideCell extends CellBase {
	kind: "slide";
	title: string;
	/** Markdown body (math, mermaid, callouts…), validated by `validateSlide`. */
	body: string;
}

export const slideModel: CellModel<SlideCell> = {
	sourceText: (cell) => cell.body,
	revisable: { field: "body", get: (cell) => cell.body, set: (cell, body) => ({ ...cell, body }) },
	toMarkdown: (cell) => ["---", "", `## ${cell.title}`, "", cell.body, ""],
	outline: (cell) => [{ level: 1, kind: "slide", text: cell.title.slice(0, 60), anchor: `cell-${cell.id}` }],
};
