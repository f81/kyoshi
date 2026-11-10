import type { BunFile } from "bun";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

export interface SourceFile {
	path: string;
	size: number;
	/** Last modification, ms since epoch. */
	modified: number;
}

export interface SourceList {
	files: SourceFile[];
	truncated: boolean;
}

const MAX_FILES = 5000;

export async function listSources(root: string): Promise<SourceList> {
	const files: SourceFile[] = [];
	let truncated = false;

	async function walk(dir: string, rel: string): Promise<void> {
		if (truncated) return;
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (truncated) return;
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			const abs = path.join(dir, entry.name);
			const relPath = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				await walk(abs, relPath);
			} else if (entry.isFile()) {
				const info = await stat(abs);
				if (files.length >= MAX_FILES) {
					truncated = true;
					return;
				}
				files.push({ path: relPath, size: info.size, modified: Math.round(info.mtimeMs) });
			}
		}
	}

	await walk(root, "");
	return { files, truncated };
}

export async function openSource(root: string, relPath: string): Promise<BunFile | null> {
	if (!relPath || path.isAbsolute(relPath)) return null;
	const segments = relPath.split(/[\\/]+/);
	if (segments.some((s) => s === "" || s === "." || s === ".." || s.startsWith("."))) return null;
	const realRoot = await realpath(root);
	let abs: string;
	try {
		abs = await realpath(path.join(realRoot, ...segments));
	} catch {
		return null;
	}
	if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) return null;
	// An innocent-looking symlink must not bypass the hidden-file boundary.
	if (path.relative(realRoot, abs).split(path.sep).some((segment) => segment.startsWith("."))) return null;
	const info = await stat(abs).catch(() => null);
	if (!info?.isFile()) return null;
	return Bun.file(abs);
}
