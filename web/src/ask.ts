/** Shared ask-flow types and cell text helpers. */
import type { Cell, CellId } from "@shared/types";

/** Composer anchor: replies become a thread under `parentId`. */
export interface AskAnchor {
	parentId: CellId;
	quote?: { cellId: CellId; text: string };
}

/** Root of a cell: threads are one level deep, so a thread cell's root is
 * its parentId; top-level cells are their own root. */
export function rootIdOf(cell: Cell, byId: Map<CellId, Cell>): CellId {
	let current = cell;
	while (current.parentId) {
		const parent = byId.get(current.parentId);
		if (!parent) break;
		current = parent;
	}
	return current.id;
}

/** The text an "Ask" on this cell quotes: first 1500 chars of the cell's
 * markdown / prompt / question prompt. */
export function cellSourceText(cell: Cell): string {
	let text: string;
	if (cell.kind === "prompt") text = cell.text;
	else if (cell.kind === "content") text = cell.markdown;
	else text = cell.question.prompt;
	return text.slice(0, 1500);
}

export function clip(text: string, max: number): string {
	return text.length > max ? text.slice(0, max) : text;
}
