import { describe, expect, test } from "bun:test";
import type { Cell, Notebook } from "../src/shared/types.ts";
import { newId } from "../src/shared/types.ts";
import { extractOutline } from "../src/shared/outline.ts";

function contentCell(markdown: string, parentId?: string): Cell {
	return {
		id: newId("c_"),
		createdAt: new Date().toISOString(),
		turnId: newId("t_"),
		...(parentId ? { parentId } : {}),
		kind: "content",
		markdown,
		status: "done",
	};
}

function nb(cells: Cell[]): Notebook {
	const now = new Date().toISOString();
	return {
		id: newId("nb_"),
		title: "Test",
		teachingMode: "standard",
		format: "notebook",
		createdAt: now,
		updatedAt: now,
		version: 1,
		cells,
		turns: {},
	};
}

describe("extractOutline", () => {
	test("headings outside fences, thread exclusion and threadCount", () => {
		const cell = contentCell("## A\n```\n## not\n```\n### B");
		const thread = contentCell("### hidden", cell.id);
		const notebook = nb([cell, thread]);

		const items = extractOutline(notebook);
		expect(items.map((i) => [i.text, i.level, i.anchor])).toEqual([
			["A", 2, `${cell.id}-h0`],
			["B", 3, `${cell.id}-h1`],
		]);
		expect(items.every((i) => i.cellId === cell.id)).toBe(true);
		expect(items[0]!.threadCount).toBe(1);
		expect(items[1]!.threadCount).toBeUndefined();
	});
});
