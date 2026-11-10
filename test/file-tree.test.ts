import { expect, test } from "bun:test";
import { buildTree, findDir, visibleRows, type TreeRow } from "../web/src/file-tree.ts";

const files = [
	{ path: "notes.md", size: 300, modified: 5 },
	{ path: "week 10/b.pdf", size: 10, modified: 1 },
	{ path: "week 2/a.md", size: 20, modified: 9 },
	{ path: "week 2/img/fig.png", size: 5, modified: 2 },
	{ path: "a.txt", size: 1, modified: 7 },
];

const names = (rows: TreeRow[]) => rows.map(({ node, depth }) => `${"  ".repeat(depth)}${node.name}`);

test("folders list before files in natural name order and expand in place", () => {
	const tree = buildTree(files);
	const sort = { key: "name" as const, desc: false };
	expect(names(visibleRows(tree, new Set(), sort))).toEqual(["week 2", "week 10", "a.txt", "notes.md"]);
	expect(names(visibleRows(tree, new Set(["week 2", "week 2/img"]), sort))).toEqual(["week 2", "  img", "    fig.png", "  a.md", "week 10", "a.txt", "notes.md"]);
	// A collapsed parent hides an expanded descendant.
	expect(names(visibleRows(tree, new Set(["week 2/img"]), sort))).toEqual(["week 2", "week 10", "a.txt", "notes.md"]);
});

test("sorting keeps folders first; folders date from their newest file and size by item count", () => {
	const tree = buildTree(files);
	expect(findDir(tree, "week 2")?.modified).toBe(9);
	expect(names(visibleRows(tree, new Set(), { key: "modified", desc: true }))).toEqual(["week 2", "week 10", "a.txt", "notes.md"]);
	expect(names(visibleRows(tree, new Set(), { key: "size", desc: false }))).toEqual(["week 10", "week 2", "a.txt", "notes.md"]);
	expect(names(visibleRows(findDir(tree, "week 2")!, new Set(), { key: "size", desc: true }))).toEqual(["img", "a.md"]);
	expect(findDir(tree, "week 3")).toBeNull();
});
