import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NotebookStore, removeSessionDir, renderNotebookMarkdown } from "../src/server/store.ts";
import type { Cell, Notebook } from "../src/shared/types.ts";
import { newId } from "../src/shared/types.ts";

async function tmp(): Promise<string> {
	return mkdtemp(path.join(tmpdir(), "kyoshi-store-"));
}

function cell(base: Partial<Cell> & { kind: Cell["kind"] }): Cell {
	return {
		id: newId("c_"),
		createdAt: new Date().toISOString(),
		turnId: newId("t_"),
		...base,
	} as Cell;
}

function sampleNotebook(): Notebook {
	const now = new Date().toISOString();
	const prompt = cell({ kind: "prompt", text: "Teach me Bayes" });
	const mcq = cell({
		kind: "question",
		question: {
			type: "mcq",
			prompt: "Which is $P(A\\mid B)$?",
			options: [
				{ text: "P(B|A)P(A)/P(B)", correct: true },
				{ text: "P(A|B)P(B)/P(A)", correct: false },
			],
			explanation: "Bayes swaps the conditioning.",
		},
		response: { type: "mcq", selected: [0], correct: true, at: now },
	});
	const short = cell({
		kind: "question",
		question: {
			type: "short",
			prompt: "Compute 1/2 as a decimal",
			answers: ["0.5", "1/2"],
			explanation: "Half.",
		},
	});
	const free = cell({
		kind: "question",
		question: {
			type: "free",
			prompt: "Explain the denominator",
			rubric: "Mentions normalisation",
			modelAnswer: "It normalises by $P(B)$.",
		},
	});
	const parts = cell({
		kind: "question",
		question: {
			type: "parts",
			prompt: "A pipeline: tokenizer, IDF, LogisticRegression.",
			parts: [
				{ type: "mcq", prompt: "Which stages learn?", options: [{ text: "IDF", correct: true }, { text: "tokenizer", correct: false }], explanation: "IDF counts documents." },
				{ type: "free", prompt: "Why?" },
			],
			rubric: "r",
			modelAnswer: "Fitted from data.",
		},
		response: { type: "parts", answers: [{ type: "mcq", selected: [0], correct: true }, { type: "free", text: "It counts." }], at: now },
	});
	const inputs = cell({
		kind: "question",
		question: {
			type: "parts",
			prompt: "Spark and ANOVA.",
			parts: [
				{ type: "grid", prompt: "Fill in the df.", layout: "table", rowLabels: ["Regression", "Error"], colLabels: ["SS", "df"], rows: [[{ given: "120" }, { answers: ["2"] }], [{ given: "80" }, { answers: ["20", "n-3"] }]], explanation: "$n-p$." },
				{ type: "order", prompt: "Order the phases.", sequence: ["map", "shuffle", "reduce"], explanation: "Map first." },
				{ type: "match", prompt: "Kind of each stage?", choices: ["Estimator", "Transformer"], items: [{ text: "IDF", answer: 0 }, { text: "Tokenizer", answer: 1 }], explanation: "IDF learns." },
			],
		},
		response: {
			type: "parts",
			answers: [
				{ type: "grid", inputs: [["", "2"], ["", "21"]], marks: [[true, true], [true, false]], correct: false },
				{ type: "order", order: [0, 2, 1], correct: false },
				{ type: "match", selected: [0, null], correct: false },
			],
			at: now,
		},
	});
	const thread = cell({ kind: "content", markdown: "Because evidence updates beliefs.", parentId: prompt.id });
	return {
		id: newId("nb_"),
		title: "Bayes",
		teachingMode: "standard",
		format: "notebook",
		createdAt: now,
		updatedAt: now,
		version: 1,
		cells: [prompt, cell({ kind: "content", markdown: "## Bayes\n$$P(A\\mid B)=\\frac{P(B\\mid A)P(A)}{P(B)}$$" }), mcq, short, free, parts, inputs, thread],
		turns: {},
	};
}

describe("renderNotebookMarkdown", () => {
	test("contains all required export shapes", () => {
		const md = renderNotebookMarkdown(sampleNotebook());
		expect(md).toContain("title: Bayes");
		expect(md).toContain("## Q1");
		expect(md).toContain("- [x] P(B|A)P(A)/P(B)");
		expect(md).toContain("- [ ] P(A|B)P(B)/P(A)");
		expect(md).toContain("> [!explanation]");
		expect(md).toContain("answer: 0.5, 1/2");
		expect(md).toContain("> [!example]- Model answer");
		expect(md).toContain("> [!note] Your answer");
		expect(md).toContain("> [!quote]- Thread");
		expect(md).toContain("> Because evidence updates beliefs.");
		expect(md).toContain("## Q4\n\nA pipeline: tokenizer, IDF, LogisticRegression.\n\n**(a)** Which stages learn?\n\n- [x] IDF\n- [ ] tokenizer\n\n> [!explanation]\n> IDF counts documents.\n\n**(b)** Why?\n\n> [!example]- Model answer\n> Fitted from data.\n\n> [!note] Your answer\n> **(a)** IDF — correct\n> \n> **(b)** It counts.");
		expect(md).toContain([
			"## Q5", "", "Spark and ANOVA.", "",
			"**(a)** Fill in the df.", "", "| | SS | df |", "|---|---|---|", "| Regression | 120 | `2` |", "| Error | 80 | `20` or `n-3` |", "", "> [!explanation]", "> $n-p$.", "",
			"**(b)** Order the phases.", "", "1. map", "2. shuffle", "3. reduce", "", "> [!explanation]", "> Map first.", "",
			"**(c)** Kind of each stage?", "", "- IDF → **Estimator**", "- Tokenizer → **Transformer**", "", "> [!explanation]", "> IDF learns.", "",
			"> [!note] Your answer",
			"> **(a)** [120, 2; 80, 21] — partly correct", "> ",
			"> **(b)** map → reduce → shuffle — incorrect", "> ",
			"> **(c)** IDF → Estimator; Tokenizer → _ — partly correct",
		].join("\n"));
	});
});

describe("NotebookStore", () => {
	test("save/load round-trip writes json and md", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const nb = sampleNotebook();
			await store.saveNotebook(nb);
			const json = await readFile(path.join(dir, "notebooks", `${nb.id}.json`), "utf8");
			expect(JSON.parse(json)).toEqual(nb);
			expect(await readdir(path.join(dir, "notebooks"))).toContain(`${nb.id}.md`);
			expect(await store.loadNotebook(nb.id)).toEqual(nb);
			expect(await store.loadNotebook("nb_missing")).toBeNull();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("load repairs doubly-escaped newlines in stored question cells", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const notebook = await store.createNotebook();
			const now = new Date().toISOString();
			const question = cell({
				kind: "question",
				question: {
					type: "free",
					prompt: "Explain:\\nwhy",
					rubric: "r\\n\\nr2",
					modelAnswer: "m\\n\\nm2",
				},
				response: {
					type: "free",
					text: "answer",
					at: now,
					feedback: { verdict: "correct", markdown: "Good.\\n\\nNext step" },
				},
			});
			const raw: Notebook = {
				...notebook,
				title: "Escapes",
				cells: [question],
			};
			await writeFile(path.join(dir, "notebooks", `${notebook.id}.json`), JSON.stringify(raw));
			const loaded = (await store.loadNotebook(notebook.id))!;
			const loadedQuestion = loaded.cells[0]!.kind === "question" ? loaded.cells[0]!.question : null;
			expect(loadedQuestion).toEqual({
				type: "free",
				prompt: "Explain:\nwhy",
				rubric: "r\n\nr2",
				modelAnswer: "m\n\nm2",
			});
			const response = loaded.cells[0]!.kind === "question" ? loaded.cells[0]!.response : undefined;
			expect(response?.type === "free" ? response.feedback?.markdown : null).toBe("Good.\n\nNext step");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("load upgrades string parts into a parts check, splitting the joined answer", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const notebook = await store.createNotebook();
			const at = new Date().toISOString();
			const legacy = { type: "free", prompt: "Setup", parts: ["Why?", "When?"], rubric: "r", modelAnswer: "m" };
			const feedback = { verdict: "partial", markdown: "Half." };
			const answered = cell({
				kind: "question",
				question: legacy as never,
				response: { type: "free", text: "**(a)** Why?\n\nBecause.\n\nIt holds.\n\n**(b)** When?\n\n_No answer._", at, feedback } as never,
			});
			const open = cell({ kind: "question", question: legacy as never });
			const edited = cell({ kind: "question", question: legacy as never, response: { type: "free", text: "hand-edited", at } });
			await writeFile(path.join(dir, "notebooks", `${notebook.id}.json`), JSON.stringify({ ...notebook, cells: [answered, open, edited] }));
			const [a, b, c] = (await store.loadNotebook(notebook.id))!.cells as Extract<Cell, { kind: "question" }>[];
			const parts = { type: "parts", prompt: "Setup", parts: [{ type: "free", prompt: "Why?" }, { type: "free", prompt: "When?" }], rubric: "r", modelAnswer: "m" };
			expect(a!.question).toEqual(parts as never);
			expect(a!.response).toEqual({ type: "parts", answers: [{ type: "free", text: "Because.\n\nIt holds." }, { type: "free", text: "" }], at, feedback } as never);
			expect(b!.question).toEqual(parts as never);
			expect(c!.question).toEqual({ type: "free", prompt: "Setup\n\n**(a)** Why?\n\n**(b)** When?", rubric: "r", modelAnswer: "m" });
			expect(c!.response).toEqual({ type: "free", text: "hand-edited", at });
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("legacy notebooks load as the notebook format; decks keep theirs and export slides", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const notebook = await store.createNotebook();
			const file = path.join(dir, "notebooks", `${notebook.id}.json`);
			const { format: _format, ...legacy } = notebook;
			await writeFile(file, JSON.stringify(legacy));
			expect((await store.loadNotebook(notebook.id))?.format).toBe("notebook");
			expect((await store.listNotebooks())[0]?.format).toBe("notebook");

			const deck = await store.createNotebook("deck");
			deck.cells.push({ id: "c_s", createdAt: deck.createdAt, turnId: "t_1", kind: "slide", title: "Prior", body: "The prior is $P(A)$." });
			await store.saveNotebook(deck);
			expect((await store.loadNotebook(deck.id))?.format).toBe("deck");
			const markdown = await readFile(path.join(dir, "notebooks", `${deck.id}.md`), "utf8");
			expect(markdown).toContain("---\n\n## Prior\n\nThe prior is $P(A)$.\n");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("new and legacy notebooks default to standard, and both modes round-trip", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const notebook = await store.createNotebook();
			expect(notebook.teachingMode).toBe("standard");
			const file = path.join(dir, "notebooks", `${notebook.id}.json`);
			const { teachingMode: _mode, ...legacy } = notebook;
			await writeFile(file, JSON.stringify(legacy));
			const loaded = (await store.loadNotebook(notebook.id))!;
			expect(loaded.teachingMode).toBe("standard");
			expect((await store.listNotebooks())[0]?.teachingMode).toBe("standard");
			expect(JSON.parse(await readFile(file, "utf8")).teachingMode).toBeUndefined();
			for (const mode of ["adhd", "standard"] as const) {
				loaded.teachingMode = mode;
				await store.saveNotebook(loaded);
				expect((await store.loadNotebook(notebook.id))?.teachingMode).toBe(mode);
				expect((await store.listNotebooks())[0]?.teachingMode).toBe(mode);
			}
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("export failure does not commit rejected metadata or advance its timestamp", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const notebook = await store.createNotebook();
			const before = structuredClone(notebook);
			const markdown = path.join(dir, "notebooks", `${notebook.id}.md`);
			await rm(markdown);
			await mkdir(markdown);
			const updated: Notebook = { ...notebook, title: "Rejected", teachingMode: "adhd" };
			await expect(store.saveNotebook(updated)).rejects.toThrow();
			expect(updated.updatedAt).toBe(before.updatedAt);
			expect(await store.loadNotebook(notebook.id)).toEqual(before);
			expect((await readdir(path.join(dir, "notebooks"))).some((file) => file.endsWith(".tmp"))).toBe(false);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("listNotebooks skips malformed files without deleting, sorts by updatedAt", async () => {
		const dir = await tmp();
		try {
			const notebooks = path.join(dir, "notebooks");
			await mkdir(notebooks, { recursive: true });
			const store = new NotebookStore(dir);
			const a = await store.createNotebook();
			const b = await store.createNotebook();
			// Force a strictly older timestamp for a instead of sleeping.
			const aFile = path.join(notebooks, `${a.id}.json`);
			const aData = JSON.parse(await readFile(aFile, "utf8")) as Notebook;
			aData.updatedAt = "2000-01-01T00:00:00.000Z";
			await writeFile(aFile, JSON.stringify(aData, null, 2) + "\n");
			await writeFile(path.join(notebooks, "nb_broken.json"), "{nope");

			const metas = await store.listNotebooks();
			expect(metas.map((m) => m.id)).toEqual([b.id, a.id]);
			// malformed file survives
			await expect(readFile(path.join(notebooks, "nb_broken.json"), "utf8")).resolves.toBe("{nope");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("deleteNotebook and removeSessionDir clean up", async () => {
		const dir = await tmp();
		try {
			const store = new NotebookStore(dir);
			const nb = await store.createNotebook();
			const sessionDir = path.join(dir, "sessions", nb.id, "sub");
			await mkdir(sessionDir, { recursive: true });
			await removeSessionDir(dir, nb.id);
			await store.deleteNotebook(nb.id);
			const names = await readdir(path.join(dir, "notebooks"));
			expect(names).toEqual([]);
			let err: NodeJS.ErrnoException | null = null;
			try {
				await readdir(path.join(dir, "sessions", nb.id));
			} catch (e) {
				err = e as NodeJS.ErrnoException;
			}
			expect(err?.code).toBe("ENOENT");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
