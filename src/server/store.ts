import { mkdir, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Cell, Notebook, NotebookMeta } from "../shared/types.ts";
import { newId } from "../shared/types.ts";

/** Legacy notebooks acquire the same default at every loading boundary. */
export function normalizeNotebook(nb: Notebook): Notebook {
	nb.teachingMode ??= "standard";
	return nb;
}

function callout(type: string, title: string, body: string[], collapsed = false): string[] {
	const head = `> [!${type}]${collapsed ? "-" : ""}${title ? ` ${title}` : ""}`;
	return [head, ...body.map((l) => `> ${l}`)];
}

function renderCellMarkdown(cell: Cell, questionNo: number): string[] {
	if (cell.kind === "prompt") {
		const body: string[] = [];
		if (cell.quote && cell.quote.text) body.push(cell.quote.text, "");
		body.push(cell.text);
		return [...callout("question", "You", body), ``];
	}
	if (cell.kind === "content") {
		return [cell.markdown, ``];
	}
	const q = cell.question;
	const lines: string[] = [`## Q${questionNo}`, ``, q.prompt, ``];
	if (q.type === "mcq") {
		for (const opt of q.options) lines.push(`- [${opt.correct ? "x" : " "}] ${opt.text}`);
		lines.push(``, ...callout("explanation", "", q.explanation.split("\n")), ``);
	} else if (q.type === "short") {
		lines.push(
			`answer: ${q.answers.join(", ")}`,
			``,
			...callout("explanation", "", q.explanation.split("\n")),
			``,
		);
	} else {
		lines.push(...callout("example", "Model answer", q.modelAnswer.split("\n"), true), ``);
	}
	if (cell.response) {
		lines.push(...callout("note", "Your answer", responseSummary(cell).split("\n")), ``);
	}
	return lines;
}

function responseSummary(cell: Extract<Cell, { kind: "question" }>): string {
	const r = cell.response;
	if (!r) return "";
	if (r.type === "mcq") {
		const opts = cell.question.type === "mcq" ? cell.question.options : [];
		const chosen = r.selected.map((i) => opts[i]?.text ?? `#${i}`).join("; ");
		return `${chosen} — ${r.correct ? "correct" : "incorrect"}`;
	}
	if (r.type === "short") return `${r.input} — ${r.correct ? "correct" : "incorrect"}`;
	return r.text;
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
		const isQuestion = cell.kind === "question";
		parts.push(...renderCellMarkdown(cell, isQuestion ? ++questionNo : questionNo));
		const thread = threadCells(nb, cell.id);
		if (thread.length > 0) {
			const body = thread.flatMap((c) => renderCellMarkdown(c, questionNo));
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
					createdAt: nb.createdAt,
					updatedAt: nb.updatedAt,
				});
			} catch {
				console.error(`Skipping malformed notebook file: ${file}`);
			}
		}
		return metas.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	async createNotebook(): Promise<Notebook> {
		const now = new Date().toISOString();
		const nb: Notebook = {
			id: newId("nb_"),
			title: "Untitled notebook",
			teachingMode: "standard",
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
