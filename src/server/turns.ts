/** Turn runner: folds agent events into notebook cells and coordinates learner turns. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gradeAnswer } from "../shared/grading/index.ts";
import {
	hasWrittenPart,
	isInputCell,
	mcqItems,
	partLabel,
	type PartResponse,
	type Question,
	type QuestionAnswer,
	type QuestionCell,
	type QuestionPart,
} from "../shared/cells/question.ts";
import type { PromptAttachment, PromptCell } from "../shared/cells/prompt.ts";
import type { SlideCell } from "../shared/cells/slide.ts";
import { groupSlides } from "../shared/deck.ts";
import { repairEscapedNewlines } from "../shared/cells/markdown.ts";
import { modelOf } from "../shared/cells/index.ts";
import type { TensorCell } from "../shared/cells/tensor.ts";
import {
	newId,
	type AgentDefaults,
	type AgentModel,
	type AgentModelRef,
	type AgentPrefs,
	type AgentStatus,
	type Cell,
	type CellBase,
	type CellId,
	type Notebook,
	type NotebookMeta,
	type ServerEvent,
	type TeachingMode,
	type Turn,
} from "../shared/types.ts";
import { AcpProcess } from "./acp.ts";
import { AGENT_NOT_CONFIGURED } from "../shared/workspace-agent.ts";
import type { HostToolCall, HostToolResult, PromptFile, PromptOutcome, RpcAgentState, RpcFrame, RpcModel } from "./agent.ts";
import { TOOL_DEFS, hostToolsFor, runHostTool } from "./tools.ts";
import { normalizeNotebook, type NotebookStore } from "./store.ts";
import { verifyMcq } from "./mcq-verifier.ts";

export class TurnError extends Error {
	constructor(
		public status: number,
		public code: string,
	) {
		super(code);
	}
}

type AgentConnection = {
	dead: boolean;
	start(): Promise<void>;
	prompt(message: string, files?: PromptFile[]): Promise<PromptOutcome>;
	abort(): void;
	onEvent(fn: (frame: RpcFrame) => void): void;
	onHostToolCall(fn: (call: HostToolCall) => Promise<HostToolResult>): void;
	close(): Promise<void>;
	kill(): void;
	getState(): Promise<RpcAgentState>;
	availableModels(): Promise<RpcModel[]>;
	setModel(provider: string, modelId: string): Promise<void>;
	thinkingLevels(): Promise<string[]>;
	setThinkingLevel(level: string): Promise<void>;
	setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }>;
};

export type AgentPatch = { model?: AgentModelRef; thinking?: string; fast?: boolean };

/** An uploaded file before it is stored under `.kyoshi/attachments/<notebookId>/`. */
export type UploadedFile = { name: string; mimeType: string; data: Uint8Array };

/** Stored attachment names keep a short, safe extension so viewers infer the type. */
function attachmentExtension(name: string): string {
	const ext = path.extname(name).toLowerCase();
	return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

const HOST_TOOL_NAMES = new Set(TOOL_DEFS.map((t) => t.name));

export interface TurnRunnerOptions {
	root: string;
	kyoshiDir: string;
	/** Shared workspace configuration, consulted on every agent spawn; `null` until an agent is chosen. */
	config: { agentCommand: string | null };
	/** Shared, mutable workspace defaults; read at every spawn. */
	defaults: AgentDefaults;
	store: NotebookStore;
	notebook: Notebook;
	agentFactory?: (sessionDir: string, teachingMode: TeachingMode) => AgentConnection;
	verifyMcq?: typeof verifyMcq;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function toolLabel(tool: string, args: Record<string, unknown>): string {
	switch (tool) {
		case "read":
			return `read ${String(args.path ?? "")}`;
		case "grep":
			return `grep "${String(args.pattern ?? "")}"`;
		case "glob":
			return `glob ${String(args.pattern ?? "")}`;
		case "task":
			return `task ${String(args.agent ?? "task")}`;
		default:
			return tool;
	}
}

function truncate(s: string, n: number): string {
	return s.length <= n ? s : s.slice(0, n);
}

/** `"<prompt>" — <what the learner gave>` for one answered item; written text,
 * grid cells and match items follow on their own lines. */
function describeAnswer(item: QuestionPart, r: PartResponse): string[] {
	const verdict = (correct: boolean) => (correct ? "correct" : "incorrect");
	if (item.type === "mcq" && r.type === "mcq") {
		const chose = r.selected.map((idx) => item.options[idx]?.text ?? "").filter((t) => t !== "").join(" | ");
		const correct = item.options.filter((o) => o.correct).map((o) => o.text).join(" | ");
		const given = chose ? `chose: "${chose}"` : "left blank";
		return [`"${truncate(item.prompt, 200)}" — ${given} — ${verdict(r.correct)}; correct: "${correct}"`];
	}
	if (item.type === "short" && r.type === "short") {
		const given = r.input.trim() ? `answered: \`${r.input}\`` : "left blank";
		return [`"${item.prompt}" — ${given} — ${verdict(r.correct)}; key: ${item.answers.join(", ")}`];
	}
	if (item.type === "grid" && r.type === "grid") {
		let right = 0;
		const cells = item.rows.flatMap((row, i) => row.flatMap((cell, j) => {
			if (!isInputCell(cell)) return [];
			const correct = r.marks[i]?.[j] === true;
			if (correct) right++;
			const name = [item.rowLabels?.[i] ?? `row ${i + 1}`, item.colLabels?.[j] ?? (row.length > 1 ? `column ${j + 1}` : "")].filter(Boolean).join(", ");
			const input = r.inputs[i]?.[j]?.trim() ?? "";
			return [`${name}: ${input ? `\`${input}\`` : "left blank"} — ${verdict(correct)}; key: ${cell.answers.join(", ")}`];
		}));
		return [`"${truncate(item.prompt, 200)}" — ${right}/${cells.length} cells correct:`, ...cells];
	}
	if (item.type === "order" && r.type === "order") {
		const chain = (order: number[]) => order.map((i) => `"${item.sequence[i]}"`).join(" → ");
		const key = r.correct ? "" : `; correct order: ${chain(item.sequence.map((_, i) => i))}`;
		return [`"${truncate(item.prompt, 200)}" — arranged: ${chain(r.order)} — ${verdict(r.correct)}${key}`];
	}
	if (item.type === "match" && r.type === "match") {
		const rows = item.items.map((it, i) => {
			const pick = r.selected[i];
			const chose = pick === null || pick === undefined ? "left blank" : `chose "${item.choices[pick]}"`;
			return `"${it.text}" — ${chose} — ${pick === it.answer ? "correct" : `incorrect; correct: "${item.choices[it.answer]}"`}`;
		});
		const right = item.items.filter((it, i) => r.selected[i] === it.answer).length;
		return [`"${truncate(item.prompt, 200)}" — ${right}/${item.items.length} matched:`, ...rows];
	}
	if (r.type === "free") return r.text.trim() ? [`"${item.prompt}" — wrote:`, ...r.text.split("\n")] : [`"${item.prompt}" — left blank`];
	return [];
}

/** A deck turn's fallback slide from prose the agent wrote without `show_slide`:
 * its first `#`/`##` heading is the title. */
function slideFromProse(prose: string): { title: string; body: string } {
	const text = prose.trim();
	const heading = /^#{1,3} +(.+)\n*/.exec(text);
	if (!heading) return { title: "Notes", body: text };
	return { title: heading[1]!.trim().slice(0, 60), body: text.slice(heading[0].length).trim() || text };
}

function titleFromText(text: string): string {
	if (text.length <= 60) return text;
	const cut = text.slice(0, 60);
	const space = cut.lastIndexOf(" ");
	return space > 0 ? cut.slice(0, space) : cut;
}

export class TurnRunner {
	private readonly opts: TurnRunnerOptions;
	private subscribers: ((ev: ServerEvent) => void)[] = [];
	private connection: AgentConnection | null = null;
	private turn: Turn | null = null;
	private currentContentId: CellId | null = null;
	private proseStarted = false;
	/** Close prose at a question only if the agent has already written its reply. */
	private proseClosed = false;
	private revision: { original: string; source: string; aborted: boolean } | null = null;
	/** Deck turns. Prompt and Continue turns (`holdProse`) keep prose off the notebook: a slide
	 * replaces it, or it becomes the slide if none is shown. `asked` is a composer prompt staged
	 * until the agent shows a detour slide (it is dropped when the agent revises `slideId` instead). */
	private deckTurn: { holdProse: boolean; prose: string; slideShown: boolean; asked?: PromptCell; slideId?: CellId } | null = null;
	/** Answered question cells waiting for their answers turn, in answer order. */
	private queuedAnswers = new Set<CellId>();
	private pendingAnswers = 0;
	private modeChange: Promise<void> | null = null;
	/** An agent model/effort change owns the idle session until it settles. */
	private agentChange: Promise<unknown> | null = null;
	private connectionStarting: Promise<AgentConnection> | null = null;
	private modelsCache: { connection: AgentConnection; models: Promise<AgentModel[]> } | null = null;
	private dirtyCells = new Map<CellId, Cell>();
	private cellTimer: ReturnType<typeof setTimeout> | null = null;
	private persistTimer: ReturnType<typeof setTimeout> | null = null;
	private saveChain: Promise<void> = Promise.resolve();
	/** True while finishTurn is still persisting/broadcasting a settled turn. */
	private finalizing = false;
	private readonly verifications = new Set<AbortController>();
	private verificationEpoch = 0;

	constructor(opts: TurnRunnerOptions) {
		this.opts = opts;
		normalizeNotebook(opts.notebook);
	}

	get notebook(): Notebook {
		return this.opts.notebook;
	}

	get meta(): NotebookMeta {
		const { id, title, teachingMode, format, createdAt, updatedAt } = this.notebook;
		return { id, title, teachingMode, format, createdAt, updatedAt };
	}

	get busy(): boolean {
		return this.turn?.status === "running" || this.queuedAnswers.size > 0 || this.verifications.size > 0 ||
			this.pendingAnswers > 0 || this.finalizing || this.modeChange !== null || this.agentChange !== null;
	}

	get editing(): boolean {
		return this.turn?.edit !== undefined;
	}

	/** Serialize persistence and metadata commits so later saves cannot restore stale metadata. */
	private save(): Promise<void> {
		const next = this.saveChain.then(() => this.opts.store.saveNotebook(this.notebook));
		this.saveChain = next.catch(() => {});
		return next;
	}

	subscribe(fn: (ev: ServerEvent) => void): () => void {
		this.subscribers.push(fn);
		return () => {
			this.subscribers = this.subscribers.filter((f) => f !== fn);
		};
	}

	private broadcast(ev: ServerEvent): void {
		if (ev.type === "cell") {
			const { cell } = ev;
			const i = this.notebook.cells.findIndex((c) => c.id === cell.id);
			if (i >= 0) ev = { ...ev, after: i === 0 ? null : this.notebook.cells[i - 1].id };
		}
		for (const fn of this.subscribers) fn(ev);
	}

	private dirty(cell: Cell): void {
		this.dirtyCells.set(cell.id, cell);
		this.cellTimer ??= setTimeout(() => this.flushDirty(), 50);
	}

	/** Broadcasts batched cell updates now, so a cell placed next is never announced before its predecessor. */
	private flushDirty(): void {
		if (this.cellTimer) clearTimeout(this.cellTimer);
		this.cellTimer = null;
		for (const c of this.dirtyCells.values()) {
			if (this.notebook.cells.includes(c)) this.broadcast({ type: "cell", cell: c });
		}
		this.dirtyCells.clear();
	}

	/** Answers turns write in place, right after the questions they answer;
	 * other turns append to the notebook. Prose that arrives after a question
	 * (allowed only when none preceded it) is the step's teaching or feedback,
	 * so it goes above the turn's first question: the question stays last. */
	private placeCell(cell: Cell): void {
		const turn = this.turn;
		const cells = this.notebook.cells;
		// A deck's next slide always goes last, even from an answers turn on an earlier slide.
		if (cell.kind === "slide") {
			cells.push(cell);
			return;
		}
		if (turn && cell.kind === "content") {
			const question = cells.findIndex((c) => c.turnId === turn.id && c.kind === "question");
			if (question >= 0) {
				cells.splice(question, 0, cell);
				return;
			}
		}
		let at = -1;
		if (turn?.after) {
			at = cells.findLastIndex((c) => c.turnId === turn.id);
			if (at < 0) at = cells.findIndex((c) => c.id === turn.after);
		}
		if (at < 0) cells.push(cell);
		else cells.splice(at + 1, 0, cell);
	}

	private schedulePersist(): void {
		if (this.persistTimer) return;
		this.persistTimer = setTimeout(() => {
			this.persistTimer = null;
			void this.save();
		}, 1000);
	}

	async startPrompt(input: {
		text: string;
		parentId?: CellId;
		quote?: { cellId: CellId; text: string };
		files?: UploadedFile[];
		/** The deck slide the learner is viewing: the agent either revises it or shows a detour slide. */
		slideId?: CellId;
	}): Promise<{
		turnId: string;
	}> {
		if (this.busy) throw new TurnError(409, "turn_running");
		this.requireAgent();
		if (input.parentId !== undefined && !this.notebook.cells.some((c) => c.id === input.parentId)) {
			throw new TurnError(400, `unknown parent cell ${input.parentId}`);
		}
		const target = input.quote ? this.notebook.cells.find((c) => c.id === input.quote!.cellId) : undefined;
		if (input.quote && !target) throw new TurnError(400, `unknown edit cell ${input.quote.cellId}`);
		const deck = this.notebook.format === "deck";
		let viewed: SlideCell | undefined;
		if (input.slideId !== undefined && deck) {
			const slide = this.notebook.cells.find((c) => c.id === input.slideId);
			if (slide?.kind !== "slide") throw new TurnError(400, `unknown slide ${input.slideId}`);
			// Attachments, slash commands, and anchored or threaded prompts keep their own paths.
			if (!input.quote && input.parentId === undefined && !input.files?.length && !input.text.startsWith("/")) viewed = slide;
		}

		const now = new Date().toISOString();
		const turn: Turn = {
			id: newId("t_"),
			kind: "prompt",
			...(input.quote
				? { edit: { cellId: input.quote.cellId, ...(input.quote.text ? { quote: input.quote.text } : {}), request: input.text } }
				: { parentId: input.parentId }),
			status: "running",
			activity: [],
		};
		this.turn = turn;
		this.notebook.turns[turn.id] = turn;

		const attachments: PromptAttachment[] = (input.files ?? []).map((file) => ({
			name: file.name,
			mimeType: file.mimeType,
			size: file.data.byteLength,
			path: `attachments/${this.notebook.id}/${newId("a_")}${attachmentExtension(file.name)}`,
		}));
		const files: PromptFile[] = attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size, path: path.resolve(this.opts.kyoshiDir, a.path) }));
		try {
			if (files.length > 0) await mkdir(path.dirname(files[0]!.path), { recursive: true });
			await Promise.all(files.map((file, i) => writeFile(file.path, input.files![i]!.data)));
		} catch (error) {
			await this.finishTurn({ status: "error", error: `Couldn't save attachments: ${errorMessage(error)}` });
			throw error;
		}

		let cell: Cell | undefined;
		let message = input.text;
		if (target && input.quote) {
			const revisable = modelOf(target).revisable;
			const source = revisable.get(target);
			this.revision = { original: source, source, aborted: false };
			if (deck) this.deckTurn = { holdProse: false, prose: "", slideShown: false };
			message = "[kyoshi] Revise the existing notebook cell below in place. The learner's request and optional selection identify the passage to improve; integrate the answer into that passage rather than adding a reply. Use revise_cell with unique exact oldText and replacement newText from the full editable source. Preserve unrelated text and existing learner work. Only this field may change; never alter answers, options, grading, diagram source, or other cells. Do not call creation or feedback tools, and do not write a separate assistant reply. End your turn after staging the revision. A turn with no actual change is an error.\n\n" +
				JSON.stringify({ cellId: target.id, field: revisable.field, source, selection: input.quote.text, request: input.text }, null, 2);
		} else if (viewed) {
			// Staged: the prompt cell appears only if the agent answers with a detour slide.
			const asked: PromptCell = { id: newId("c_"), createdAt: now, turnId: turn.id, kind: "prompt", text: input.text };
			this.revision = { original: viewed.body, source: viewed.body, aborted: false };
			this.deckTurn = { holdProse: true, prose: "", slideShown: false, asked, slideId: viewed.id };
			message = "[kyoshi] The learner is viewing the deck slide below and wrote the message in `request`. Decide how to answer it, then write no other reply:\n" +
				"- If it asks about something on this slide, or about an earlier idea or term they are missing or have forgotten, answer it inside this slide: call revise_cell (oldText/newText against the slide body) to weave a short answer in, e.g. a `> [!note] Refresher` callout right after the passage it concerns. Keep the slide short, preserve the rest of it, and do not show a slide or pose a question.\n" +
				"- Otherwise (a new topic, a tangent, a request to go further or to practise), call show_slide once for a detour slide that answers it, then pose at most one check for it.\n\n" +
				JSON.stringify({ slideId: viewed.id, title: viewed.title, body: viewed.body, request: input.text }, null, 2);
		} else {
			cell = {
				id: newId("c_"),
				createdAt: now,
				turnId: turn.id,
				parentId: input.parentId,
				kind: "prompt",
				text: input.text,
				...(attachments.length > 0 ? { attachments } : {}),
			};
			this.notebook.cells.push(cell);
			if (this.notebook.title === "Untitled notebook") this.notebook.title = titleFromText(input.text || attachments[0]!.name);
			if (deck) this.deckTurn = { holdProse: input.parentId === undefined, prose: "", slideShown: false };
		}

		await this.save();
		if (cell) this.broadcast({ type: "cell", cell });
		this.broadcast({ type: "turn", turn });
		this.broadcast({ type: "meta", meta: this.meta });

		let connection: AgentConnection;
		try {
			connection = await this.ensureConnection();
		} catch (error) {
			await this.finishTurn({ status: "error", error: error instanceof Error ? error.message : String(error) });
			throw new TurnError(502, `agent_start_failed: ${error instanceof Error ? error.message : String(error)}`);
		}

		if (this.revision?.aborted) await this.finishTurn({ status: "aborted" });
		else void this.runPrompt(connection, message, files);
		return { turnId: turn.id };
	}

	private async runPrompt(connection: AgentConnection, message: string, files: PromptFile[] = []): Promise<void> {
		let outcome: PromptOutcome;
		try {
			outcome = await connection.prompt(message, files);
		} catch (error) {
			await this.finishTurn({ status: "error", error: error instanceof Error ? error.message : String(error) });
			return;
		}
		await this.finishTurn(outcome);
	}

	/** Rejects agent work before it starts while the workspace has no agent. */
	private requireAgent(): void {
		if (!this.opts.agentFactory && this.opts.config.agentCommand === null) throw new TurnError(409, AGENT_NOT_CONFIGURED);
	}

	/** One live agent per notebook; concurrent callers share a single startup. */
	private ensureConnection(): Promise<AgentConnection> {
		if (this.connection && !this.connection.dead) return Promise.resolve(this.connection);
		if (this.connectionStarting) return this.connectionStarting;
		this.connection = null;
		const sessionDir = path.join(this.opts.kyoshiDir, "sessions", this.notebook.id);
		const command = this.opts.config.agentCommand;
		let created: AgentConnection;
		if (this.opts.agentFactory) created = this.opts.agentFactory(sessionDir, this.notebook.teachingMode);
		else if (command === null) return Promise.reject(new TurnError(409, AGENT_NOT_CONFIGURED));
		else {
			created = new AcpProcess({
				root: this.opts.root,
				sessionDir,
				command,
				getContext: () => JSON.stringify(this.notebook),
				teachingMode: this.notebook.teachingMode,
				format: this.notebook.format,
				hostTools: hostToolsFor(this.notebook.format),
			});
		}
		created.onEvent((frame) => this.onFrame(frame));
		created.onHostToolCall((call) => runHostTool(call, this));
		const starting = created
			.start()
			.then(() => this.applyDefaults(created))
			.then(() => this.applyPrefs(created))
			.then(() => {
				this.connection = created;
				return created;
			})
			.catch((error) => {
				this.connection = null;
				created.kill();
				throw error;
			})
			.finally(() => {
				if (this.connectionStarting === starting) this.connectionStarting = null;
			});
		this.connectionStarting = starting;
		return starting;
	}

	/** Defaults belong to the agent that advertised their model, never to another provider. */
	private async applyDefaults(agent: AgentConnection): Promise<void> {
		const model = this.opts.defaults.model;
		if (!model || this.notebook.agent?.model) return;
		const split = model.indexOf("/");
		if (split < 1) return;
		const provider = model.slice(0, split);
		const id = model.slice(split + 1);
		const catalog = await agent.availableModels();
		if (!catalog.some((m) => m.provider === provider && m.id === id)) return;
		await agent.setModel(provider, id);
		if (this.notebook.agent?.thinking === undefined && (await agent.thinkingLevels()).includes(this.opts.defaults.thinking)) {
			await agent.setThinkingLevel(this.opts.defaults.thinking);
		}
	}

	/** Re-applies notebook overrides to a fresh process. A preference the agent no longer accepts
	 * (model removed from the catalog, effort or fast mode unsupported) is dropped and persisted,
	 * so a stale choice can never keep the notebook from starting. */
	private async applyPrefs(connection: AgentConnection): Promise<void> {
		const prefs = this.notebook.agent;
		if (!prefs) return;
		const dropped: string[] = [];
		if (prefs.model) {
			try {
				await connection.setModel(prefs.model.provider, prefs.model.id);
			} catch (error) {
				dropped.push(`model ${prefs.model.provider}/${prefs.model.id} (${errorMessage(error)})`);
				delete prefs.model;
			}
		}
		if (prefs.thinking !== undefined) {
			if ((await connection.thinkingLevels()).includes(prefs.thinking)) {
				await connection.setThinkingLevel(prefs.thinking);
			} else {
				dropped.push(`thinking level ${prefs.thinking}`);
				delete prefs.thinking;
			}
		}
		if (prefs.fast !== undefined) {
			try {
				await connection.setFastMode(prefs.fast);
			} catch (error) {
				dropped.push(`fast mode (${errorMessage(error)})`);
				delete prefs.fast;
			}
		}
		if (dropped.length > 0) {
			console.warn(`kyoshi: notebook ${this.notebook.id} dropped saved ${dropped.join(", ")}`);
			await this.save();
		}
	}

	private async readStatus(connection: AgentConnection): Promise<AgentStatus> {
		const [state, thinkingLevels] = await Promise.all([connection.getState(), connection.thinkingLevels()]);
		const usage = state.contextUsage;
		return {
			model: state.model
				? { provider: state.model.provider, id: state.model.id, name: state.model.name ?? state.model.id }
				: null,
			thinking: state.thinkingLevel ?? null,
			thinkingLevels,
			fast: { enabled: state.fastModeEnabled === true, active: state.fastModeActive === true },
			context: usage ? { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent } : null,
			commands: state.commands ?? [],
			...(state.capabilities ? { capabilities: state.capabilities } : {}),
			prefs: { ...this.notebook.agent },
			defaults: { ...this.opts.defaults },
		};
	}

	private async liveConnection(): Promise<AgentConnection> {
		// A status read during a mode commit must not start an agent with outgoing instructions.
		while (this.modeChange) await this.modeChange.catch(() => {});
		this.requireAgent();
		try {
			return await this.ensureConnection();
		} catch (error) {
			throw new TurnError(502, `agent_start_failed: ${errorMessage(error)}`);
		}
	}

	/** Live model, effort and speed tier; starts the agent when it is not running. */
	async agentStatus(): Promise<AgentStatus> {
		return this.readStatus(await this.liveConnection());
	}

	/** Agent model catalog, cached for the life of the process. */
	async listModels(): Promise<AgentModel[]> {
		const connection = await this.liveConnection();
		if (this.modelsCache?.connection !== connection) {
			const models = connection.availableModels().then((list) =>
				list.map((m) => ({
					provider: m.provider,
					id: m.id,
					name: m.name ?? m.id,
					efforts: m.thinking?.efforts ?? [],
				})),
			);
			models.catch(() => {
				if (this.modelsCache?.models === models) this.modelsCache = null;
			});
			this.modelsCache = { connection, models };
		}
		return this.modelsCache.models;
	}

	/** Applies model, then effort, then fast mode to the live session and saves them as notebook overrides. */
	async updateAgent(patch: AgentPatch): Promise<AgentStatus> {
		const { model, thinking, fast } = patch;
		if (
			model !== undefined &&
			(typeof model !== "object" || model === null || typeof model.provider !== "string" ||
				typeof model.id !== "string" || !model.provider || !model.id)
		) {
			throw new TurnError(400, "model must be { provider, id }");
		}
		if (thinking !== undefined && (typeof thinking !== "string" || !thinking)) {
			throw new TurnError(400, "thinking must be a level name");
		}
		if (fast !== undefined && typeof fast !== "boolean") throw new TurnError(400, "fast must be a boolean");
		if (model === undefined && thinking === undefined && fast === undefined) {
			throw new TurnError(400, "empty agent update");
		}
		if (this.busy) throw new TurnError(409, "turn_running");

		const change = (async () => {
			const connection = await this.liveConnection();
			const prefs: AgentPrefs = { ...this.notebook.agent };
			if (model) {
				try {
					await connection.setModel(model.provider, model.id);
				} catch (error) {
					throw new TurnError(400, errorMessage(error));
				}
				prefs.model = { provider: model.provider, id: model.id };
			}
			if (thinking !== undefined) {
				const levels = await connection.thinkingLevels();
				if (!levels.includes(thinking)) {
					throw new TurnError(400, `thinking level ${thinking} is not available for this model (${levels.join(", ")})`);
				}
				await connection.setThinkingLevel(thinking);
			}
			if (fast !== undefined) {
				try {
					await connection.setFastMode(fast);
				} catch (error) {
					throw new TurnError(400, errorMessage(error));
				}
			}
			const status = await this.readStatus(connection);
			// Record the agent's selected settings after a model switch.
			if (thinking !== undefined || (model && prefs.thinking !== undefined)) {
				if (status.thinking === null) delete prefs.thinking;
				else prefs.thinking = status.thinking;
			}
			if (fast !== undefined || (model && prefs.fast !== undefined)) prefs.fast = status.fast.enabled;
			const previous = this.notebook.agent;
			this.notebook.agent = prefs;
			try {
				await this.save();
			} catch (error) {
				this.notebook.agent = previous;
				throw error;
			}
			status.prefs = { ...prefs };
			this.broadcast({ type: "agent", agent: status });
			return status;
		})();
		this.agentChange = change;
		try {
			return await change;
		} finally {
			if (this.agentChange === change) this.agentChange = null;
			this.startQueuedAnswers();
		}
	}

	/** Pushes fresh status (context usage, clamped effort, changed defaults) to subscribers without starting connection. */
	publishAgent(): void {
		const connection = this.connection;
		if (!connection || connection.dead) return;
		void this.readStatus(connection).then(
			(agent) => this.broadcast({ type: "agent", agent }),
			() => {},
		);
	}

	/** Folds an connection event frame into the running turn. */
	private onFrame(frame: RpcFrame): void {
		if (frame.type === "commands_update") {
			this.publishAgent();
			return;
		}
		const turn = this.turn;
		if (!turn || turn.status !== "running") return;

		if (frame.type === "message_update") {
			if (turn.edit || this.proseClosed) return;
			const ev = frame.assistantMessageEvent;
			if (typeof ev !== "object" || ev === null || !("type" in ev) || ev.type !== "text_delta") return;
			if (!("delta" in ev) || typeof ev.delta !== "string") return;
			const deck = this.deckTurn;
			if (deck?.slideShown) return;
			if (deck?.holdProse) {
				deck.prose += ev.delta;
				return;
			}
			this.proseStarted ||= /\S/.test(ev.delta);
			const cell = this.currentContentCell();
			cell.markdown += ev.delta;
			this.dirty(cell);
			this.schedulePersist();
			return;
		}

		if (frame.type === "message_end") {
			if (turn.edit || this.proseClosed) return;
			const message = frame.message;
			if (typeof message !== "object" || message === null || !("role" in message) || message.role !== "assistant") {
				return;
			}
			const deck = this.deckTurn;
			if (deck?.slideShown) return;
			if (deck?.holdProse) {
				if (deck.prose.length > 0) deck.prose += "\n\n";
				return;
			}
			const cell = this.currentContentId
				? this.notebook.cells.find((c) => c.id === this.currentContentId)
				: undefined;
			if (cell && cell.kind === "content" && cell.markdown.length > 0) {
				cell.markdown += "\n\n";
				this.dirty(cell);
			}
			return;
		}

		if (frame.type === "tool_execution_start") {
			const toolName = String(frame.toolName ?? "");
			if (HOST_TOOL_NAMES.has(toolName)) return;
			// RPC frame payload: narrow unknown args to a string-keyed record once.
			const rawArgs = frame.args;
			const args = (typeof rawArgs === "object" && rawArgs !== null ? rawArgs : {}) as Record<string, unknown>;
			turn.activity.push({
				toolCallId: String(frame.toolCallId ?? ""),
				tool: toolName,
				label: toolLabel(toolName, args),
				status: "running",
			});
			this.broadcast({ type: "turn", turn: { ...turn, activity: [...turn.activity] } });
			return;
		}

		if (frame.type === "tool_execution_end") {
			const entry = turn.activity.find((a) => a.toolCallId === frame.toolCallId);
			if (entry) {
				entry.status = frame.isError === true ? "error" : "done";
				this.broadcast({ type: "turn", turn: { ...turn, activity: [...turn.activity] } });
			}
			return;
		}
		// thinking_delta and unknown frame types are ignored.
	}

	private currentContentCell(): Extract<Cell, { kind: "content" }> {
		const existing = this.currentContentId
			? this.notebook.cells.find((c) => c.id === this.currentContentId)
			: undefined;
		if (existing && existing.kind === "content") return existing;
		const turn = this.turn!;
		const cell: Extract<Cell, { kind: "content" }> = {
			id: newId("c_"),
			createdAt: new Date().toISOString(),
			turnId: turn.id,
			parentId: turn.parentId,
			kind: "content",
			markdown: "",
			status: "streaming",
		};
		this.placeCell(cell);
		this.currentContentId = cell.id;
		return cell;
	}

	private async finishTurn(outcome: PromptOutcome): Promise<void> {
		const turn = this.turn;
		if (!turn || turn.status !== "running") return;
		this.finalizing = true;
		if (turn.edit) {
			await this.finishRevision(turn, outcome);
		} else {
			turn.status = outcome.status;
			if (outcome.error) turn.error = outcome.error;

			const touched: Cell[] = [];
			touched.push(...this.settleDeckTurn(turn));
			if (this.currentContentId) {
				const cell = this.notebook.cells.find((c) => c.id === this.currentContentId);
				if (cell && cell.kind === "content" && cell.status === "streaming") {
					cell.status = outcome.status === "completed" ? "done" : outcome.status;
					touched.push(cell);
				}
				this.currentContentId = null;
			}
			// Drop content cells that ended up empty.
			for (let i = this.notebook.cells.length - 1; i >= 0; i--) {
				const c = this.notebook.cells[i];
				if (c.kind === "content" && c.turnId === turn.id && c.markdown.trim() === "") {
					this.notebook.cells.splice(i, 1);
				}
			}

			if (this.persistTimer) {
				clearTimeout(this.persistTimer);
				this.persistTimer = null;
			}
			await this.save();
			this.broadcast({ type: "turn", turn: { ...turn, activity: [...turn.activity] } });
			for (const cell of touched) this.broadcast({ type: "cell", cell });
		}

		this.turn = null;
		this.revision = null;
		this.deckTurn = null;
		this.proseStarted = false;
		this.proseClosed = false;
		this.finalizing = false;
		this.startQueuedAnswers();
		this.publishAgent();
	}

	private async finishRevision(turn: Turn, outcome: PromptOutcome): Promise<void> {
		const edit = turn.edit!;
		const revision = this.revision;
		turn.status = revision?.aborted ? "aborted" : outcome.status;
		if (outcome.error) turn.error = outcome.error;
		if (turn.status === "completed" && (!revision || revision.source === revision.original)) {
			turn.status = "error";
			turn.error = "The revision made no changes; the original cell was kept.";
		}
		let touched: Cell | undefined;
		try {
			if (turn.status === "completed" && revision) {
				const target = this.notebook.cells.find((cell) => cell.id === edit.cellId);
				if (target?.kind === "question") await this.verifyQuestion({ ...target.question, prompt: revision.source });
				if (revision.aborted) throw new Error("Revision cancelled during verification");
				const commit = this.saveChain.then(async () => {
					const index = this.notebook.cells.findIndex((c) => c.id === edit.cellId);
					if (revision.aborted) throw new Error("Revision cancelled before commit");
					if (index < 0) throw new Error(`unknown edit cell ${edit.cellId}`);
					const revised = (cell: Cell) => modelOf(cell).revisable.set(cell, revision.source);
					const updated: Notebook = {
						...this.notebook,
						cells: this.notebook.cells.map((cell, i) => i === index ? revised(cell) : cell),
						turns: { ...this.notebook.turns, [turn.id]: { ...turn, edit: { ...edit, updated: true, previous: revision.original } } },
					};
					await this.opts.store.saveNotebook(updated);
					const cell = revised(this.notebook.cells[index]);
					this.notebook.cells[index] = cell;
					this.notebook.updatedAt = updated.updatedAt;
					edit.updated = true;
					edit.previous = revision.original;
					this.dirtyCells.delete(cell.id);
					touched = cell;
				});
				this.saveChain = commit.catch(() => {});
				await commit;
			} else {
				await this.save();
			}
		} catch (error) {
			turn.status = revision?.aborted ? "aborted" : "error";
			turn.error = `Could not commit revision; the original cell was kept: ${errorMessage(error)}`;
			await this.save().catch(() => {});
		}
		if (touched) this.broadcast({ type: "cell", cell: touched });
		this.broadcast({ type: "turn", turn: { ...turn, edit: { ...edit }, activity: [...turn.activity] } });
	}

	reviseCell(oldText: string, newText: string): { ok: true } | { ok: false; error: string } {
		const revision = this.revision;
		const deck = this.deckTurn;
		const turn = this.turn;
		if (!this.editing && turn?.status === "running" && revision && !revision.aborted && deck?.slideId && !deck.slideShown) {
			// The agent chose to answer the learner inside the slide they are viewing.
			turn.edit = { cellId: deck.slideId, request: deck.asked?.text ?? "" };
			deck.asked = undefined;
			deck.prose = "";
			this.broadcast({ type: "turn", turn: { ...turn, edit: { ...turn.edit }, activity: [...turn.activity] } });
		}
		if (!this.editing || this.turn?.status !== "running" || !revision || revision.aborted) {
			return {
				ok: false,
				error: deck?.slideShown
					? "This turn already showed a slide; revise_cell is no longer available."
					: "revise_cell is only available during a running Ask revision.",
			};
		}
		if (oldText === newText) return { ok: false, error: "Revision is a no-op; oldText and newText must differ." };
		if (oldText === "") {
			if (revision.source !== "") return { ok: false, error: "Empty oldText is only allowed for an empty editable source." };
			revision.source = newText;
			return { ok: true };
		}
		const start = revision.source.indexOf(oldText);
		if (start < 0) return { ok: false, error: "oldText does not exactly match the current editable source." };
		if (revision.source.indexOf(oldText, start + 1) >= 0) {
			return { ok: false, error: "oldText is ambiguous; include enough surrounding text to match exactly once." };
		}
		revision.source = revision.source.slice(0, start) + newText + revision.source.slice(start + oldText.length);
		return { ok: true };
	}

	async abort(): Promise<void> {
		this.verificationEpoch++;
		for (const controller of this.verifications) controller.abort();
		if (this.turn?.status !== "running" && !this.finalizing) return;
		if (this.revision) this.revision.aborted = true;
		this.connection?.abort();
	}

	async answer(
		cellId: CellId,
		payload: QuestionAnswer,
	): Promise<Cell> {
		// A mode update owns the idle session until its durable commit (or rollback).
		while (this.modeChange) await this.modeChange.catch(() => {});
		const cell = this.notebook.cells.find((c) => c.id === cellId);
		if (!cell) throw new TurnError(404, `unknown cell ${cellId}`);
		if (cell.kind !== "question") throw new TurnError(404, "not a question");
		if (cell.response) throw new TurnError(409, "already_answered");
		const response = gradeAnswer(cellId, cell.question, payload, new Date().toISOString());
		if (!response) throw new TurnError(400, "payload does not match question");
		cell.response = response;

		this.pendingAnswers++;
		try {
			await this.save();
			this.broadcast({ type: "cell", cell });
		} finally {
			this.pendingAnswers--;
		}
		this.queueUnreportedAnswers();
		return cell;
	}

	/** Queues an answers turn for every answered question not yet reported, in notebook order.
	 * Each answer gets its own reply directly below its question. Sweeping all questions (not
	 * just the one answered) also recovers answers left waiting by the former whole-set rule. */
	private queueUnreportedAnswers(): void {
		const reported = new Set<CellId>(this.queuedAnswers);
		for (const turn of Object.values(this.notebook.turns)) {
			if (turn.kind === "answers" && turn.after) reported.add(turn.after);
		}
		for (const c of this.notebook.cells) {
			if (c.kind !== "question" || !c.response || reported.has(c.id)) continue;
			if (this.notebook.turns[c.turnId]?.answersReported) continue;
			this.queuedAnswers.add(c.id);
		}
		this.startQueuedAnswers();
	}

	private startQueuedAnswers(): void {
		if (this.turn || this.finalizing || this.pendingAnswers > 0 || this.modeChange || this.agentChange) return;
		const queued = this.queuedAnswers.values().next().value;
		if (queued === undefined) return;
		this.queuedAnswers.delete(queued);
		// Admission is synchronous, so no idle gap exists between queued turns.
		void this.startAnswersTurn(queued);
	}

	private buildAnswerMessage(cell: Extract<Cell, { kind: "question" }>): string {
		const q = cell.question;
		const r = cell.response!;
		const lines: string[] = ["[kyoshi] The learner answered a question."];
		if (q.type === "parts" && r.type === "parts") {
			lines.push(`Cell ${cell.id} (parts): "${q.prompt}"`);
			for (const [i, part] of q.parts.entries()) {
				const [head, ...rest] = describeAnswer(part, r.answers[i]!);
				lines.push(`   ${partLabel(i)} ${part.type}: ${head}`, ...rest.map((line) => `      ${line}`));
			}
			if (hasWrittenPart(q)) {
				lines.push("   → Grade the written parts with grade_response before writing feedback: one verdict for the whole check, counting the parts graded above.");
			}
		} else if (q.type !== "parts" && r.type !== "parts") {
			const [head, ...rest] = describeAnswer(q, r);
			lines.push(`Cell ${cell.id} (${q.type}): ${head}`, ...rest.map((line) => `   ${line}`));
			if (q.type === "free") lines.push(`   → Grade this with grade_response before writing feedback.`);
		}

		// Where the reply lands decides what it may do: within an open set it is feedback only;
		// above later lesson material it must not continue the lesson.
		const cells = this.notebook.cells;
		const set = new Set(cells.filter((c) => c.kind === "question" && c.turnId === cell.turnId).map((c) => c.id));
		const open = cells.filter((c) => set.has(c.id) && c.kind === "question" && !c.response).length;
		const setTurns = new Set([cell.turnId]);
		for (const t of Object.values(this.notebook.turns)) if (t.after && set.has(t.after)) setTurns.add(t.id);
		const later = cells
			.slice(cells.indexOf(cell) + 1)
			.filter((c) => c.parentId === cell.parentId && !setTurns.has(c.turnId)).length;
		lines.push(
			"Your reply is inserted directly below this question. Say what was right or wrong and why. A correct pick (mcq, match, or order) alone is weak evidence (it may be a guess); it is not proof the step landed. Do not end with a menu of options.",
		);
		if (open > 0) {
			lines.push(
				`${open} other question${open === 1 ? " of this set is" : "s of this set are"} still unanswered. Give feedback on this answer only — re-explain the idea if it was missed — and do not continue the lesson or pose new questions yet.`,
			);
		} else if (this.notebook.format === "deck") {
			const last = groupSlides(cells).at(-1);
			const onLast = last?.cells.some((c) => c.id === cell.id) === true;
			lines.push(
				onLast
					? "This is a deck: your feedback (one or two lines) appears under the question on the learner's current slide. If the answer landed, stop after the feedback — the learner presses Continue for the next slide. If it did not, call show_slide once for a retry slide that re-explains the idea differently (a new representation or a simpler instance), then pose one new check on it."
					: "This is a deck and the question is on an earlier slide the learner went back to. Give feedback only (one or two lines); do not show a slide or pose a question.",
			);
		} else if (later > 0) {
			lines.push(
				`This question is earlier in the notebook, above ${later} later cell${later === 1 ? "" : "s"} the learner has already seen. Keep the reply about this answer — feedback, and a re-explanation or a follow-up check on the same idea if needed. Do not continue the lesson past what follows or repeat it.`,
			);
		} else {
			lines.push(
				"Then continue per your teaching mode — next step if it landed, re-explain differently or break it into smaller steps if it did not.",
			);
		}
		return lines.join("\n");
	}

	private async startAnswersTurn(questionId: CellId): Promise<void> {
		const question = this.notebook.cells.find((c) => c.id === questionId);
		if (question?.kind !== "question" || !question.response) {
			this.startQueuedAnswers();
			return;
		}
		const turn: Turn = {
			id: newId("t_"),
			kind: "answers",
			parentId: question.parentId,
			after: question.id,
			status: "running",
			activity: [],
		};
		this.turn = turn;
		this.notebook.turns[turn.id] = turn;
		if (this.notebook.format === "deck") this.deckTurn = { holdProse: false, prose: "", slideShown: false };
		this.broadcast({ type: "turn", turn });

		let connection: AgentConnection;
		try {
			connection = await this.ensureConnection();
		} catch (error) {
			await this.finishTurn({ status: "error", error: error instanceof Error ? error.message : String(error) });
			return;
		}
		await this.runPrompt(connection, this.buildAnswerMessage(question));
	}

	async updateMetadata(patch: { title?: string; teachingMode?: TeachingMode }): Promise<NotebookMeta> {
		const { title, teachingMode } = patch;
		if (title !== undefined && (typeof title !== "string" || title.length < 1 || title.length > 120)) {
			throw new TurnError(400, "title must be 1-120 characters");
		}
		if (teachingMode !== undefined && teachingMode !== "standard" && teachingMode !== "adhd") {
			throw new TurnError(400, "invalid teachingMode");
		}
		if (title === undefined && teachingMode === undefined) throw new TurnError(400, "empty notebook update");
		const modeChanged = teachingMode !== undefined && teachingMode !== this.notebook.teachingMode;
		if (modeChanged && this.busy) throw new TurnError(409, "turn_running");

		const next = this.saveChain.then(async () => {
			if (modeChanged) {
				// Finish the old connection before starting a session with new teaching instructions.
				// A status read may be mid-startup and carries the old instructions too.
				const live = this.connection ?? (await this.connectionStarting?.catch(() => null));
				await live?.close();
				this.connection = null;
			}
			const updated: Notebook = {
				...this.notebook,
				...(title !== undefined ? { title } : {}),
				...(modeChanged ? { teachingMode: teachingMode! } : {}),
			};
			await this.opts.store.saveNotebook(updated);
			// Publish only after persistence succeeds; failures leave live metadata unchanged.
			this.notebook.title = updated.title;
			this.notebook.teachingMode = updated.teachingMode;
			this.notebook.updatedAt = updated.updatedAt;
			this.broadcast({ type: "meta", meta: this.meta });
		});
		this.saveChain = next.catch(() => {});
		if (modeChanged) this.modeChange = next;
		try {
			await next;
			return this.meta;
		} finally {
			if (this.modeChange === next) this.modeChange = null;
			this.startQueuedAnswers();
		}
	}

	/** Appends a cell created by a host tool to the running turn. Closes the
	 * streaming content cell first so text after the tool call starts a new
	 * content cell below this one (notebook order = agent order). */
	private appendToolCell<C extends Cell>(fields: Omit<C, keyof CellBase>): C {
		const turn = this.turn;
		const turnId = turn?.id ?? Object.keys(this.notebook.turns).at(-1) ?? newId("t_");
		if (this.currentContentId) {
			const index = this.notebook.cells.findIndex((c) => c.id === this.currentContentId);
			const cell = this.notebook.cells[index];
			if (cell?.kind === "content" && cell.status === "streaming") {
				cell.status = "done";
				// Drop whitespace-only prose now so the next cell is never placed after a cell finishTurn removes.
				if (cell.markdown.trim() === "") this.notebook.cells.splice(index, 1);
			}
			this.currentContentId = null;
		}
		this.flushDirty();
		const cell = {
			id: newId("c_"),
			createdAt: new Date().toISOString(),
			turnId,
			parentId: turn?.parentId,
			...fields,
		} as C;
		this.placeCell(cell);
		void this.save();
		this.broadcast({ type: "cell", cell });
		return cell;
	}

	/** Runs the blind verifier on every multiple-choice item the question publishes,
	 * in parallel; the first rejection cancels the rest and fails the question. */
	async verifyQuestion(q: Question): Promise<void> {
		const items = mcqItems(q);
		if (items.length === 0) return;
		const controller = new AbortController();
		const command = this.opts.config.agentCommand;
		this.verifications.add(controller);
		try {
			if (command === null) throw new Error("MCQ verification failed: no agent is configured");
			const verify = this.opts.verifyMcq ?? verifyMcq;
			const failures: string[] = [];
			await Promise.all(items.map(async ({ label, mcq }) => {
				const result = await verify(mcq, { root: this.opts.root, command, signal: controller.signal });
				if (result.ok || controller.signal.aborted) return;
				failures.push(label ? `part ${label}: ${result.error}` : result.error);
				controller.abort();
			}));
			if (failures.length > 0) throw new Error(`MCQ verification failed: ${failures[0]}`);
			if (controller.signal.aborted) throw new Error("MCQ verification cancelled");
		} finally {
			this.verifications.delete(controller);
		}
	}

	/** True once the running turn's prose is closed by a question posed after it. */
	get proseBeforeQuestion(): boolean {
		// After a deck slide, later prose is dropped anyway: the agent should just stop.
		return this.proseClosed || this.deckTurn?.slideShown === true;
	}

	get slideRequired(): boolean {
		const deck = this.deckTurn;
		return deck !== null && deck.holdProse && !deck.slideShown;
	}

	addSlide(slide: { title: string; body: string }): { ok: true; id: CellId } | { ok: false; error: string } {
		const deck = this.deckTurn;
		const turn = this.turn;
		if (this.notebook.format !== "deck" || !turn || turn.status !== "running") {
			return { ok: false, error: "show_slide is only available in a deck while a turn is running." };
		}
		if (!deck) return { ok: false, error: "show_slide is not available in this turn." };
		if (deck.slideShown) {
			return { ok: false, error: "One slide per turn: this turn already showed one. End your turn; the learner presses Continue when ready for the next slide." };
		}
		deck.slideShown = true;
		deck.prose = "";
		// A detour slide: the learner's staged question is no longer a revision request.
		if (deck.slideId) this.revision = null;
		if (deck.asked) {
			this.materializeAsked(deck.asked);
			deck.asked = undefined;
		}
		return { ok: true, id: this.appendToolCell<SlideCell>({ kind: "slide", ...slide }).id };
	}

	/** Adds a staged deck prompt cell (the "You asked" chip) at the end of the notebook. */
	private materializeAsked(asked: PromptCell): void {
		this.notebook.cells.push(asked);
		if (this.notebook.title === "Untitled notebook") this.notebook.title = titleFromText(asked.text);
		this.broadcast({ type: "cell", cell: asked });
		this.broadcast({ type: "meta", meta: this.meta });
	}

	/** Ends a deck turn that showed no slide: held prose from a completed turn becomes the slide,
	 * and a staged learner question is kept either way. Returns the cells it added. */
	private settleDeckTurn(turn: Turn): Cell[] {
		const deck = this.deckTurn;
		if (!deck || deck.slideShown) return [];
		const added: Cell[] = [];
		if (deck.asked) {
			this.notebook.cells.push(deck.asked);
			if (this.notebook.title === "Untitled notebook") this.notebook.title = titleFromText(deck.asked.text);
			added.push(deck.asked);
			deck.asked = undefined;
		}
		if (!deck.holdProse) return added;
		if (turn.status === "completed" && deck.prose.trim()) {
			const slide: SlideCell = {
				id: newId("c_"),
				createdAt: new Date().toISOString(),
				turnId: turn.id,
				kind: "slide",
				...slideFromProse(deck.prose),
			};
			this.notebook.cells.push(slide);
			added.push(slide);
		} else if (turn.status === "completed") {
			turn.status = "error";
			turn.error = "The teacher showed no slide.";
		}
		deck.prose = "";
		return added;
	}

	/** Continue (or Skip) on a deck slide: a turn with no prompt cell asking for the next slide. */
	async continueDeck(slideId: CellId): Promise<{ turnId: string }> {
		if (this.busy) throw new TurnError(409, "turn_running");
		if (this.notebook.format !== "deck") throw new TurnError(400, "not a deck");
		const slides = groupSlides(this.notebook.cells);
		const slide = slides.find((s) => s.slide.id === slideId);
		if (!slide) throw new TurnError(400, `unknown slide ${slideId}`);
		this.requireAgent();
		const open = slide.cells.filter((c): c is QuestionCell => c.kind === "question" && !c.response);
		const turn: Turn = { id: newId("t_"), kind: "continue", status: "running", activity: [] };
		this.turn = turn;
		this.notebook.turns[turn.id] = turn;
		this.deckTurn = { holdProse: true, prose: "", slideShown: false };
		await this.save();
		this.broadcast({ type: "turn", turn });

		const title = `slide ${slide.slide.id} "${slide.slide.title}"`;
		const message = [
			open.length > 0
				? `[kyoshi] The learner skipped the check on ${title} (cell${open.length === 1 ? "" : "s"} ${open.map((c) => c.id).join(", ")}) without answering and pressed Skip. Move on, but do not treat that step as learned.`
				: `[kyoshi] The learner finished ${title} and pressed Continue.`,
			"Show the next slide with show_slide (one slide, at most one check), then end your turn. If the plan is done, show a short closing summary slide instead.",
		].join("\n");
		let connection: AgentConnection;
		try {
			connection = await this.ensureConnection();
		} catch (error) {
			await this.finishTurn({ status: "error", error: errorMessage(error) });
			throw new TurnError(502, `agent_start_failed: ${errorMessage(error)}`);
		}
		void this.runPrompt(connection, message);
		return { turnId: turn.id };
	}

	async addQuestion(q: Question): Promise<CellId> {
		const turn = this.turn;
		// A retried call (e.g. after the agent's MCP request timed out) returns the cell already posted.
		const posed = (): CellId | undefined => {
			const key = JSON.stringify(q);
			return this.notebook.cells.find((c) =>
				c.kind === "question" && turn !== null && c.turnId === turn.id && JSON.stringify(c.question) === key
			)?.id;
		};
		const existing = posed();
		if (existing) return existing;
		const epoch = this.verificationEpoch;
		await this.verifyQuestion(q);
		if (this.verificationEpoch !== epoch || this.turn !== turn || (turn && turn.status !== "running")) {
			throw new Error("The question's turn is no longer running");
		}
		const raced = posed();
		if (raced) return raced;
		this.proseClosed ||= this.proseStarted;
		return this.appendToolCell<QuestionCell>({ kind: "question", question: q }).id;
	}

	addTensorDiagram(diagram: { title: string; source: string; caption?: string }): CellId {
		return this.appendToolCell<TensorCell>({ kind: "tensor", ...diagram }).id;
	}

	recordFeedback(
		cellId: string,
		verdict: "correct" | "partial" | "incorrect",
		feedback: string,
	): { ok: true } | { ok: false; error: string } {
		const cell = this.notebook.cells.find((c) => c.id === cellId);
		const q = cell?.kind === "question" ? cell.question : undefined;
		if (cell?.kind !== "question" || !(q?.type === "free" || (q?.type === "parts" && hasWrittenPart(q)))) {
			return { ok: false, error: `No question with a written answer has id ${cellId}; picks and values are graded automatically` };
		}
		const response = cell.response;
		if (response === undefined || (response.type !== "free" && response.type !== "parts")) {
			return { ok: false, error: `Question ${cellId} has no answer yet` };
		}
		response.feedback = { verdict, markdown: repairEscapedNewlines(feedback) };
		void this.save();
		this.broadcast({ type: "cell", cell });
		return { ok: true };
	}

	/** Stops an idle connection before changing the workspace command. */
	async closeAgent(): Promise<void> {
		if (this.busy) throw new TurnError(409, "turn_running");
		const closing = (async () => {
			const live = this.connection ?? (await this.connectionStarting?.catch(() => null));
			await live?.close();
			this.connection = null;
			this.modelsCache = null;
		})();
		this.agentChange = closing;
		try {
			await closing;
		} finally {
			if (this.agentChange === closing) this.agentChange = null;
		}
	}

	killAgent(): void {
		this.verificationEpoch++;
		for (const controller of this.verifications) controller.abort();
		this.connection?.kill();
		this.connection = null;
	}
}
