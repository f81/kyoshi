import type { Cell, Notebook } from "./types.ts";

export interface OutlineItem {
	cellId: string;
	level: 1 | 2 | 3;
	kind: "prompt" | "heading" | "question";
	text: string;
	anchor: string;
	threadCount?: number;
}

/** Removes inline markdown emphasis, code and links, keeping readable text. */
export function stripMarkdown(md: string): string {
	return md
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/`+/g, "")
		.replace(/\*\*|__|~~/g, "")
		.replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, "$1$2")
		.replace(/\$/g, "")
		.trim();
}

/** Headings `^#{1,3} ` outside ``` fences; returns 1-based depth and text. */
export function extractHeadings(markdown: string): { level: 1 | 2 | 3; text: string }[] {
	const out: { level: 1 | 2 | 3; text: string }[] = [];
	let inFence = false;
	for (const line of markdown.split("\n")) {
		if (/^\s*```/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		const match = /^(#{1,3}) (.*)$/.exec(line);
		if (match) {
			out.push({ level: match[1].length as 1 | 2 | 3, text: stripMarkdown(match[2]) });
		}
	}
	return out;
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
		const first = count !== undefined ? { threadCount: count } : {};
		if (cell.kind === "prompt") {
			items.push({
				cellId: cell.id,
				level: 1,
				kind: "prompt",
				text: cell.text.slice(0, 60),
				anchor: `cell-${cell.id}`,
				...first,
			});
		} else if (cell.kind === "content") {
			const headings = extractHeadings(cell.markdown);
			headings.forEach((h, i) => {
				items.push({
					cellId: cell.id,
					level: h.level,
					kind: "heading",
					text: h.text,
					anchor: `${cell.id}-h${i}`,
					...(i === 0 ? first : {}),
				});
			});
		} else {
			items.push({
				cellId: cell.id,
				level: 2,
				kind: "question",
				text: `Q · ${cell.question.prompt.slice(0, 50)}`,
				anchor: `cell-${cell.id}`,
				...first,
			});
		}
	}
	return items;
}
