import { mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { modelOf } from "../shared/cells/index.ts";
import { repairQuestionCell, upgradeLegacyParts } from "../shared/cells/question.ts";
import type { Cell, Notebook, NotebookFormat, NotebookMeta } from "../shared/types.ts";
import { newId } from "../shared/types.ts";

/** Legacy notebooks acquire the same default at every loading boundary. */
export function normalizeNotebook(nb: Notebook): Notebook {
	nb.teachingMode ??= "standard";
	nb.format ??= "notebook";
	for (const cell of nb.cells) {
		if (cell.kind !== "question") continue;
		upgradeLegacyParts(cell);
		repairQuestionCell(cell);
	}
	return nb;
}

function threadCells(nb: Notebook, rootId: string): Cell[] {
	return nb.cells.filter((c) => {
		const seen = new Set<string>();
		let parentId = c.parentId;
		while (parentId) {
			if (parentId === rootId) return true;
			if (seen.has(parentId)) return false;
			seen.add(parentId);
			const parent = nb.cells.find((x) => x.id === parentId);
			parentId = parent?.parentId;
		}
		return false;
	});
}

export function renderNotebookMarkdown(nb: Notebook): string {
	const parts: string[] = [`---`, `title: ${nb.title}`, `---`, ``];
	let questionNo = 0;
	for (const cell of nb.cells) {
		if (cell.parentId) continue;
		const model = modelOf(cell);
		parts.push(...model.toMarkdown(cell, { number: model.numbered ? ++questionNo : questionNo }));
		const thread = threadCells(nb, cell.id);
		if (thread.length > 0) {
			const body = thread.flatMap((c) => modelOf(c).toMarkdown(c, { number: questionNo }));
			parts.push(`> [!quote]- Thread`, ...body.map((l) => `> ${l}`), ``);
		}
	}
	let out = parts.join("\n");
	if (!out.endsWith("\n")) out += "\n";
	return out;
}

export function removeSessionDir(kyoshiDir: string, id: string): Promise<void> {
	return rm(path.join(kyoshiDir, "sessions", id), { recursive: true, force: true });
}

export class NotebookStore {
	private readonly dir: string;

	constructor(kyoshiDir: string) {
		this.dir = path.join(kyoshiDir, "notebooks");
	}

	async listNotebooks(): Promise<NotebookMeta[]> {
		await mkdir(this.dir, { recursive: true });
		const metas: NotebookMeta[] = [];
		for (const name of await readdir(this.dir)) {
			if (!name.endsWith(".json")) continue;
			const file = path.join(this.dir, name);
			try {
				const nb = normalizeNotebook(JSON.parse(await readFile(file, "utf8")) as Notebook);
				metas.push({
					id: nb.id,
					title: nb.title,
					teachingMode: nb.teachingMode,
					format: nb.format,
					createdAt: nb.createdAt,
					updatedAt: nb.updatedAt,
				});
			} catch {
				console.error(`Skipping malformed notebook file: ${file}`);
			}
		}
		return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	async createNotebook(format: NotebookFormat = "notebook"): Promise<Notebook> {
		const now = new Date().toISOString();
		const nb: Notebook = {
			id: newId("nb_"),
			title: "Untitled notebook",
			teachingMode: "standard",
			format,
			createdAt: now,
			updatedAt: now,
			version: 1,
			cells: [],
			turns: {},
		};
		await this.saveNotebook(nb);
		return nb;
	}

	async loadNotebook(id: string): Promise<Notebook | null> {
		try {
			const raw = await readFile(path.join(this.dir, `${id}.json`), "utf8");
			return normalizeNotebook(JSON.parse(raw) as Notebook);
		} catch {
			return null;
		}
	}

	private saveChains = new Map<string, Promise<void>>();

	async saveNotebook(nb: Notebook): Promise<void> {
		const prev = this.saveChains.get(nb.id) ?? Promise.resolve();
		const next = prev.catch(() => {}).then(async () => {
			await mkdir(this.dir, { recursive: true });
			const updatedAt = new Date().toISOString();
			const saved = { ...nb, updatedAt };
			const target = path.join(this.dir, `${nb.id}.json`);
			const markdown = path.join(this.dir, `${nb.id}.md`);
			const suffix = `.${process.pid}.${Date.now()}.tmp`;
			const tmpPath = target + suffix;
			const tmpMarkdown = markdown + suffix;
			try {
				await writeFile(tmpPath, JSON.stringify(saved, null, 2) + "\n");
				await writeFile(tmpMarkdown, renderNotebookMarkdown(saved));
				// JSON is authoritative: an export failure must not commit a rejected metadata update.
				await rename(tmpMarkdown, markdown);
				await rename(tmpPath, target);
				nb.updatedAt = updatedAt;
			} finally {
				await Promise.allSettled([unlink(tmpPath), unlink(tmpMarkdown)]);
			}
		});
		this.saveChains.set(nb.id, next);
		try {
			await next;
		} finally {
			if (this.saveChains.get(nb.id) === next) this.saveChains.delete(nb.id);
		}
	}

	async deleteNotebook(id: string): Promise<void> {
		await Promise.allSettled([
			unlink(path.join(this.dir, `${id}.json`)),
			unlink(path.join(this.dir, `${id}.md`)),
		]);
	}
}
