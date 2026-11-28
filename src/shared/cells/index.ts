/**
 * Cell kinds — browser-safe half (server + web). Each kind lives in its own
 * module here (data type + `CellModel`) and in `web/src/cells/<kind>/` (view +
 * CSS, registered in `web/src/cells/registry.ts`).
 *
 * Adding a kind:
 *   1. `src/shared/cells/<kind>.ts`: `interface XCell extends CellBase { kind: "x"; … }`
 *      and `export const xModel: CellModel<XCell>`.
 *   2. Add `XCell` to the `Cell` union in `src/shared/types.ts`.
 *   3. Register `x: xModel` below and `x: XView` in `web/src/cells/registry.ts`
 *      (both maps are exhaustive over `CellKind`, so tsc flags a missing entry).
 *   4. Create the cell where it originates (usually a host tool in
 *      `src/server/tools.ts` / `TurnRunner` in `src/server/turns.ts`).
 */
import type { Cell } from "../types.ts";
import type { OutlineItem } from "../outline.ts";
import { contentModel } from "./content.ts";
import { promptModel } from "./prompt.ts";
import { questionModel } from "./question.ts";
import { slideModel } from "./slide.ts";
import { tensorModel } from "./tensor.ts";

export type CellKind = Cell["kind"];
export type CellOf<K extends CellKind> = Extract<Cell, { kind: K }>;

/** Kind-specific behavior that is not rendering. */
export interface CellModel<C extends Cell> {
	/** Counted in the export's `## Q<n>` numbering; `number` is this cell's index. */
	numbered?: boolean;
	/** The cell's own text, quoted by "Ask" and copied by "Copy markdown". */
	sourceText(cell: C): string;
	/** Lines for the notebook's Markdown export (`<id>.md`); end with a blank line. */
	toMarkdown(cell: C, ctx: { number: number }): string[];
	/** Left-rail outline entries for a top-level cell (may be empty). */
	outline(cell: C): Omit<OutlineItem, "cellId" | "threadCount">[];
	/** The one text field an Ask revision rewrites in place: its name for the agent, read, and replace. */
	revisable: {
		field: string;
		get(cell: C): string;
		set(cell: C, text: string): C;
	};
}

export const cellModels: { [K in CellKind]: CellModel<CellOf<K>> } = {
	prompt: promptModel,
	content: contentModel,
	question: questionModel,
	tensor: tensorModel,
	slide: slideModel,
};

/** The model for `cell`'s kind (TS can't correlate the indexed lookup itself). */
export function modelOf<C extends Cell>(cell: C): CellModel<C> {
	return cellModels[cell.kind] as unknown as CellModel<C>;
}

/** The text an "Ask" on this cell quotes: first 1500 chars of its source. */
export function cellSourceText(cell: Cell): string {
	return modelOf(cell).sourceText(cell).slice(0, 1500);
}
