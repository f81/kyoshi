/** Folder tree over the flat workspace file listing, for the file finder. */
import type { SourceFile } from "./api";
import { matchingFiles } from "./file-mentions";

export interface FileNode {
	kind: "file";
	name: string;
	path: string;
	size: number;
	modified: number;
}

export interface DirNode {
	kind: "dir";
	name: string;
	/** "" for the workspace root. */
	path: string;
	children: TreeNode[];
	/** Newest modification of any file below. */
	modified: number;
}

export type TreeNode = FileNode | DirNode;

export type SortKey = "name" | "modified" | "size";
export interface Sort {
	key: SortKey;
	desc: boolean;
}

export interface TreeRow {
	node: TreeNode;
	depth: number;
}

export function buildTree(files: SourceFile[]): DirNode {
	const root: DirNode = { kind: "dir", name: "", path: "", children: [], modified: 0 };
	const dirs = new Map<string, DirNode>([["", root]]);
	for (const file of files) {
		const parts = file.path.split("/");
		const chain = [root];
		let parent = root;
		for (let i = 0; i < parts.length - 1; i++) {
			const path = parent.path ? `${parent.path}/${parts[i]}` : parts[i]!;
			let dir = dirs.get(path);
			if (!dir) {
				dir = { kind: "dir", name: parts[i]!, path, children: [], modified: 0 };
				dirs.set(path, dir);
				parent.children.push(dir);
			}
			chain.push(dir);
			parent = dir;
		}
		parent.children.push({ kind: "file", name: parts[parts.length - 1]!, path: file.path, size: file.size, modified: file.modified });
		for (const dir of chain) dir.modified = Math.max(dir.modified, file.modified);
	}
	return root;
}

export function findDir(root: DirNode, path: string): DirNode | null {
	if (!path) return root;
	let dir: DirNode = root;
	for (const name of path.split("/")) {
		const next = dir.children.find((child): child is DirNode => child.kind === "dir" && child.name === name);
		if (!next) return null;
		dir = next;
	}
	return dir;
}

/** Folder paths enclosing `path`, outermost first. */
export function ancestorsOf(path: string): string[] {
	const parts = path.split("/");
	return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function parentOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash === -1 ? "" : path.slice(0, slash);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders before files; ties on the sort key fall back to name order. A folder's size is its item count. */
function compare(a: TreeNode, b: TreeNode, sort: Sort): number {
	if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
	const byName = collator.compare(a.name, b.name);
	const key = sort.key === "name" ? byName
		: sort.key === "modified" ? a.modified - b.modified
		: (a.kind === "dir" ? a.children.length : a.size) - (b.kind === "dir" ? b.children.length : b.size);
	return (sort.desc ? -key : key) || byName;
}

/** Rows of `dir` in display order, descending into expanded folders. */
export function visibleRows(dir: DirNode, expanded: ReadonlySet<string>, sort: Sort): TreeRow[] {
	const rows: TreeRow[] = [];
	const walk = (node: DirNode, depth: number) => {
		for (const child of [...node.children].sort((a, b) => compare(a, b, sort))) {
			rows.push({ node: child, depth });
			if (child.kind === "dir" && expanded.has(child.path)) walk(child, depth + 1);
		}
	};
	walk(dir, 0);
	return rows;
}

/** Files anywhere in the workspace matching `query`, best matches first. */
export function searchRows(files: SourceFile[], query: string): TreeRow[] {
	return matchingFiles(files, query).map((file) => ({
		node: { kind: "file", name: file.path.slice(file.path.lastIndexOf("/") + 1), path: file.path, size: file.size, modified: file.modified },
		depth: 0,
	}));
}
