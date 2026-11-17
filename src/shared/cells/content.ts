/** Assistant content cell: streamed Markdown (with math, code, mermaid…). */
import type { CellBase } from "../types.ts";
import type { CellModel } from "./index.ts";

export interface ContentCell extends CellBase {
	kind: "content";
	markdown: string;
	status: "streaming" | "done" | "aborted" | "error";
}

/** Removes inline markdown emphasis, code and links, keeping readable text. */
function stripMarkdown(md: string): string {
	return md
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/`+/g, "")
		.replace(/\*\*|__|~~/g, "")
		.replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, "$1$2")
		.replace(/\$/g, "")
		.trim();
}

/** Headings `^#{1,3} ` outside ``` fences; returns 1-based depth and text. */
function extractHeadings(markdown: string): { level: 1 | 2 | 3; text: string }[] {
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

export const contentModel: CellModel<ContentCell> = {
	sourceText: (cell) => cell.markdown,
	revisable: { field: "markdown", get: (cell) => cell.markdown, set: (cell, markdown) => ({ ...cell, markdown }) },
	toMarkdown: (cell) => [cell.markdown, ``],
	/** Anchors `${id}-h${i}` match the ids ContentView assigns after render. */
	outline: (cell) =>
		extractHeadings(cell.markdown).map((h, i) => ({
			level: h.level,
			kind: "heading",
			text: h.text,
			anchor: `${cell.id}-h${i}`,
		})),
};
