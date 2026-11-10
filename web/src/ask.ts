/** Shared ask-flow types and helpers. */
import type { Cell, CellId } from "@shared/types";

/** A quoted ask revises that cell in place; parent-only anchors continue older threads. */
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
