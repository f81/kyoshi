import { modelOf } from "./cells/index.ts";
import type { Cell, Notebook } from "./types.ts";

export interface OutlineItem {
	cellId: string;
	level: 1 | 2 | 3;
	kind: "prompt" | "heading" | "question" | "figure" | "slide";
	text: string;
	anchor: string;
	threadCount?: number;
}

function rootOf(cell: Cell, byId: Map<string, Cell>): string {
	let current = cell;
	while (current.parentId) {
		const parent = byId.get(current.parentId);
		if (!parent) break;
		current = parent;
	}
	return current.id;
}

export function extractOutline(nb: Notebook): OutlineItem[] {
	const byId = new Map(nb.cells.map((c) => [c.id, c]));
	const threadCounts = new Map<string, number>();
	for (const cell of nb.cells) {
		if (!cell.parentId) continue;
		const root = rootOf(cell, byId);
		threadCounts.set(root, (threadCounts.get(root) ?? 0) + 1);
	}

	const items: OutlineItem[] = [];
	for (const cell of nb.cells) {
		if (cell.parentId) continue;
		const count = threadCounts.get(cell.id);
		modelOf(cell).outline(cell).forEach((entry, i) => {
			items.push({ cellId: cell.id, ...entry, ...(i === 0 && count !== undefined ? { threadCount: count } : {}) });
		});
	}
	return items;
}
