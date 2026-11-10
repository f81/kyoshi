/** Turn runner: drives omp turns, folds RPC frames into notebook cells (step 5 of KYOSHI_PLAN.md). */
import path from "node:path";
import { gradeMcq, gradeShort } from "../shared/grading/index.ts";
import type { Question, QuestionResponse } from "../shared/cells/question.ts";
import {
	newId,
	type AgentDefaults,
	type AgentModel,
	type AgentModelRef,
	type AgentPrefs,
	type AgentStatus,
	type Cell,
	type CellId,
	type Notebook,
	type NotebookMeta,
	type ServerEvent,
	type TeachingMode,
	type Turn,
} from "../shared/types.ts";
import {
	OmpProcess,
	type HostToolCall,
	type HostToolResult,
	type PromptOutcome,
	type RpcAgentState,
	type RpcFrame,
	type RpcModel,
} from "./omp.ts";
import { TOOL_DEFS, runHostTool } from "./tools.ts";
import { normalizeNotebook, type NotebookStore } from "./store.ts";

export class TurnError extends Error {
	constructor(
		public status: number,
		public code: string,
	) {
		super(code);
	}
}

type OmpLike = {
	dead: boolean;
	start(): Promise<void>;
	prompt(message: string): Promise<PromptOutcome>;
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

const HOST_TOOL_NAMES = new Set(TOOL_DEFS.map((t) => t.name));

export interface TurnRunnerOptions {
	root: string;
	kyoshiDir: string;
	ompBin: string;
	/** Shared, mutable workspace defaults; read at every spawn. */
	defaults: AgentDefaults;
	store: NotebookStore;
	notebook: Notebook;
	ompFactory?: (sessionDir: string, teachingMode: TeachingMode) => OmpLike;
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

function titleFromText(text: string): string {
	if (text.length <= 60) return text;
	const cut = text.slice(0, 60);
	const space = cut.lastIndexOf(" ");
	return space > 0 ? cut.slice(0, space) : cut;
}

export class TurnRunner {
	private readonly opts: TurnRunnerOptions;
	private subscribers: ((ev: ServerEvent) => void)[] = [];
	private omp: OmpLike | null = null;
	private turn: Turn | null = null;
	private currentContentId: CellId | null = null;
	private queuedAnswersTurnIds = new Set<string>();
	private pendingAnswers = 0;
	private modeChange: Promise<void> | null = null;
	/** An agent model/effort change owns the idle session until it settles. */
	private agentChange: Promise<unknown> | null = null;
	private ompStarting: Promise<OmpLike> | null = null;
	private modelsCache: { omp: OmpLike; models: Promise<AgentModel[]> } | null = null;
	private dirtyCells = new Map<CellId, Cell>();
	private cellTimer: ReturnType<typeof setTimeout> | null = null;
	private persistTimer: ReturnType<typeof setTimeout> | null = null;
	private saveChain: Promise<void> = Promise.resolve();
	/** True while finishTurn is still persisting/broadcasting a settled turn. */
	private finalizing = false;

	constructor(opts: TurnRunnerOptions) {
		this.opts = opts;
		normalizeNotebook(opts.notebook);
	}

	get notebook(): Notebook {
		return this.opts.notebook;
	}

	get meta(): NotebookMeta {
		const { id, title, teachingMode, createdAt, updatedAt } = this.notebook;
		return { id, title, teachingMode, createdAt, updatedAt };
	}

	get busy(): boolean {
		return this.turn?.status === "running" || this.queuedAnswersTurnIds.size > 0 ||
			this.pendingAnswers > 0 || this.finalizing || this.modeChange !== null || this.agentChange !== null;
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
		for (const fn of this.subscribers) fn(ev);
	}

	private dirty(cell: Cell): void {
		this.dirtyCells.set(cell.id, cell);
		if (!this.cellTimer) {
			this.cellTimer = setTimeout(() => {
				this.cellTimer = null;
				for (const c of this.dirtyCells.values()) this.broadcast({ type: "cell", cell: c });
				this.dirtyCells.clear();
			}, 50);
		}
	}

	private schedulePersist(): void {
		if (this.persistTimer) return;
		this.persistTimer = setTimeout(() => {
			this.persistTimer = null;
			void this.save();
		}, 1000);
	}

	async startPrompt(input: { text: string; parentId?: CellId; quote?: { cellId: CellId; text: string } }): Promise<{
		turnId: string;
	}> {
		if (this.busy) throw new TurnError(409, "turn_running");
		if (input.parentId !== undefined && !this.notebook.cells.some((c) => c.id === input.parentId)) {
			throw new TurnError(400, `unknown parent cell ${input.parentId}`);
		}
		if (input.quote && !this.notebook.cells.some((c) => c.id === input.quote!.cellId)) {
			throw new TurnError(400, `unknown parent cell ${input.quote.cellId}`);
		}

		const now = new Date().toISOString();
		const turn: Turn = {
			id: newId("t_"),
			kind: "prompt",
			parentId: input.parentId,
			status: "running",
			activity: [],
		};
		this.turn = turn;
		this.notebook.turns[turn.id] = turn;

		const cell: Cell = {
			id: newId("c_"),
			createdAt: now,
			turnId: turn.id,
			parentId: input.parentId,
			kind: "prompt",
			text: input.text,
			...(input.quote ? { quote: input.quote } : {}),
		};
		this.notebook.cells.push(cell);

		if (this.notebook.title === "Untitled notebook") {
			this.notebook.title = titleFromText(input.text);
		}

		await this.save();
		this.broadcast({ type: "cell", cell });
		this.broadcast({ type: "turn", turn });
		this.broadcast({ type: "meta", meta: this.meta });

		let message = input.text;
		if (input.quote) {
			const quoted = truncate(input.quote.text, 2000)
				.split("\n")
				.map((line) => `> ${line}`)
				.join("\n");
			message = `The learner is asking about earlier notebook cell ${input.quote.cellId}. Quoted passage:\n${quoted}\n\n${input.text}`;
		}

		let omp: OmpLike;
		try {
			omp = await this.ensureOmp();
		} catch (error) {
			await this.finishTurn({ status: "error", error: error instanceof Error ? error.message : String(error) });
			throw new TurnError(502, `omp_start_failed: ${error instanceof Error ? error.message : String(error)}`);
		}

		void this.runPrompt(omp, message);
		return { turnId: turn.id };
	}

	private async runPrompt(omp: OmpLike, message: string): Promise<void> {
		let outcome: PromptOutcome;
		try {
			outcome = await omp.prompt(message);
		} catch (error) {
			await this.finishTurn({ status: "error", error: error instanceof Error ? error.message : String(error) });
			return;
		}
		await this.finishTurn(outcome);
	}

	/** One live omp per notebook; concurrent callers share a single startup. */
	private ensureOmp(): Promise<OmpLike> {
		if (this.omp && !this.omp.dead) return Promise.resolve(this.omp);
		if (this.ompStarting) return this.ompStarting;
		this.omp = null;
		const sessionDir = path.join(this.opts.kyoshiDir, "sessions", this.notebook.id);
		const created: OmpLike = this.opts.ompFactory
			? this.opts.ompFactory(sessionDir, this.notebook.teachingMode)
			: new OmpProcess({
					root: this.opts.root,
					sessionDir,
					ompBin: this.opts.ompBin,
					model: this.opts.defaults.model,
					thinking: this.opts.defaults.thinking,
					teachingMode: this.notebook.teachingMode,
					hostTools: TOOL_DEFS,
				});
		created.onEvent((frame) => this.onFrame(frame));
		created.onHostToolCall((call) => runHostTool(call, this));
		const starting = created
			.start()
			.then(() => this.applyPrefs(created))
			.then(() => {
				this.omp = created;
				return created;
			})
			.catch((error) => {
				this.omp = null;
				created.kill();
				throw error;
			})
			.finally(() => {
				if (this.ompStarting === starting) this.ompStarting = null;
			});
		this.ompStarting = starting;
		return starting;
	}

	/** Re-applies notebook overrides to a fresh process. A preference omp no longer accepts
	 * (model removed from the catalog, effort or fast mode unsupported) is dropped and persisted,
	 * so a stale choice can never keep the notebook from starting. */
	private async applyPrefs(omp: OmpLike): Promise<void> {
		const prefs = this.notebook.agent;
		if (!prefs) return;
		const dropped: string[] = [];
		if (prefs.model) {
			try {
				await omp.setModel(prefs.model.provider, prefs.model.id);
			} catch (error) {
				dropped.push(`model ${prefs.model.provider}/${prefs.model.id} (${errorMessage(error)})`);
				delete prefs.model;
			}
		}
		if (prefs.thinking !== undefined) {
			if ((await omp.thinkingLevels()).includes(prefs.thinking)) {
				await omp.setThinkingLevel(prefs.thinking);
			} else {
				dropped.push(`thinking level ${prefs.thinking}`);
				delete prefs.thinking;
			}
		}
		if (prefs.fast !== undefined) {
			try {
				await omp.setFastMode(prefs.fast);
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

	private async readStatus(omp: OmpLike): Promise<AgentStatus> {
		const [state, thinkingLevels] = await Promise.all([omp.getState(), omp.thinkingLevels()]);
		const usage = state.contextUsage;
		return {
			model: state.model
				? { provider: state.model.provider, id: state.model.id, name: state.model.name ?? state.model.id }
				: null,
			thinking: state.thinkingLevel ?? null,
			thinkingLevels,
			fast: { enabled: state.fastModeEnabled === true, active: state.fastModeActive === true },
			context: usage ? { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent } : null,
			prefs: { ...this.notebook.agent },
			defaults: { ...this.opts.defaults },
		};
	}

	private async liveOmp(): Promise<OmpLike> {
		// A status read during a mode commit must not respawn omp with the outgoing prompt.
		while (this.modeChange) await this.modeChange.catch(() => {});
		try {
			return await this.ensureOmp();
		} catch (error) {
			throw new TurnError(502, `omp_start_failed: ${errorMessage(error)}`);
		}
	}

	/** Live model, effort and speed tier; starts omp when it is not running. */
	async agentStatus(): Promise<AgentStatus> {
		return this.readStatus(await this.liveOmp());
	}

	/** omp's model catalog, cached for the life of the process. */
	async listModels(): Promise<AgentModel[]> {
		const omp = await this.liveOmp();
		if (this.modelsCache?.omp !== omp) {
			const models = omp.availableModels().then((list) =>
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
			this.modelsCache = { omp, models };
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
			const omp = await this.liveOmp();
			const prefs: AgentPrefs = { ...this.notebook.agent };
			if (model) {
				try {
					await omp.setModel(model.provider, model.id);
				} catch (error) {
					throw new TurnError(400, errorMessage(error));
				}
				prefs.model = { provider: model.provider, id: model.id };
			}
			if (thinking !== undefined) {
				const levels = await omp.thinkingLevels();
				if (!levels.includes(thinking)) {
					throw new TurnError(400, `thinking level ${thinking} is not available for this model (${levels.join(", ")})`);
				}
				await omp.setThinkingLevel(thinking);
			}
			if (fast !== undefined) {
				try {
					await omp.setFastMode(fast);
				} catch (error) {
					throw new TurnError(400, errorMessage(error));
				}
			}
			const status = await this.readStatus(omp);
			// Record what omp actually selected: a model switch may clamp effort or disable fast mode.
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

	/** Pushes fresh status (context usage, clamped effort, changed defaults) to subscribers without starting omp. */
	publishAgent(): void {
		const omp = this.omp;
		if (!omp || omp.dead) return;
		void this.readStatus(omp).then(
			(agent) => this.broadcast({ type: "agent", agent }),
			() => {},
		);
	}

	/** Folds an omp event frame into the running turn. */
	private onFrame(frame: RpcFrame): void {
		const turn = this.turn;
		if (!turn || turn.status !== "running") return;

		if (frame.type === "message_update") {
			const ev = frame.assistantMessageEvent;
			if (typeof ev !== "object" || ev === null || !("type" in ev) || ev.type !== "text_delta") return;
			if (!("delta" in ev) || typeof ev.delta !== "string") return;
			const cell = this.currentContentCell();
			cell.markdown += ev.delta;
			this.dirty(cell);
			this.schedulePersist();
			return;
		}

		if (frame.type === "message_end") {
			const message = frame.message;
			if (typeof message !== "object" || message === null || !("role" in message) || message.role !== "assistant") {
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
		this.notebook.cells.push(cell);
		this.currentContentId = cell.id;
		return cell;
	}

	private async finishTurn(outcome: PromptOutcome): Promise<void> {
		const turn = this.turn;
		if (!turn || turn.status !== "running") return;
		this.finalizing = true;
		turn.status = outcome.status;
		if (outcome.error) turn.error = outcome.error;

		const touched: Cell[] = [];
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

		this.turn = null;
		this.finalizing = false;
		this.startQueuedAnswers();
		this.publishAgent();
	}

	async abort(): Promise<void> {
		if (this.turn?.status === "running" && this.omp) this.omp.abort();
	}

	async answer(
		cellId: CellId,
		payload: { type: "mcq"; selected: number[] } | { type: "short"; input: string } | { type: "free"; text: string },
	): Promise<Cell> {
		// A mode update owns the idle session until its durable commit (or rollback).
		while (this.modeChange) await this.modeChange.catch(() => {});
		const cell = this.notebook.cells.find((c) => c.id === cellId);
		if (!cell) throw new TurnError(404, `unknown cell ${cellId}`);
		if (cell.kind !== "question") throw new TurnError(404, "not a question");
		if (cell.response) throw new TurnError(409, "already_answered");
		if (cell.question.type !== payload.type) throw new TurnError(400, "payload type does not match question");

		const at = new Date().toISOString();
		let response: QuestionResponse;
		if (payload.type === "mcq") {
			if (cell.question.type !== "mcq") throw new TurnError(400, "payload type does not match question");
			response = { type: "mcq", selected: payload.selected, correct: gradeMcq(cell.question, payload.selected), at };
		} else if (payload.type === "short") {
			if (cell.question.type !== "short") throw new TurnError(400, "payload type does not match question");
			response = {
				type: "short",
				input: payload.input,
				correct: gradeShort(cellId, cell.question, payload.input),
				at,
			};
		} else {
			if (cell.question.type !== "free") throw new TurnError(400, "payload type does not match question");
			response = { type: "free", text: payload.text, at };
		}
		cell.response = response;

		this.pendingAnswers++;
		try {
			await this.save();
			this.broadcast({ type: "cell", cell });
		} finally {
			this.pendingAnswers--;
		}
		this.checkAnswerBatch(cell.turnId);
		return cell;
	}

	/** If every question of the turn is answered and not yet reported, start (or queue) the answers turn. */
	private checkAnswerBatch(turnId: string): void {
		const turn = this.notebook.turns[turnId];
		if (!turn || turn.answersReported === true) return;
		const questions = this.notebook.cells.filter((c): c is Extract<Cell, { kind: "question" }> =>
			c.kind === "question" ? c.turnId === turnId : false,
		);
		if (questions.length === 0 || !questions.every((c) => c.response !== undefined)) return;
		turn.answersReported = true;
		this.queuedAnswersTurnIds.add(turnId);
		this.startQueuedAnswers();
	}

	private startQueuedAnswers(): void {
		if (this.turn || this.finalizing || this.pendingAnswers > 0 || this.modeChange || this.agentChange) return;
		const queued = this.queuedAnswersTurnIds.values().next().value;
		if (queued === undefined) return;
		this.queuedAnswersTurnIds.delete(queued);
		// Admission is synchronous, so no idle gap exists between queued turns.
		void this.startAnswersTurn(queued);
	}

	private buildAnswersMessage(turnId: string): { message: string; parentId?: CellId } {
		const questions = this.notebook.cells.filter(
			(c): c is Extract<Cell, { kind: "question" }> => c.kind === "question" && c.turnId === turnId,
		);
		const lines: string[] = ["[kyoshi] The learner answered your question set."];
		questions.forEach((cell, i) => {
			const q = cell.question;
			const r = cell.response!;
			const n = i + 1;
			if (q.type === "mcq" && r.type === "mcq") {
				const chose = r.selected.map((idx) => q.options[idx]?.text ?? "").filter((t) => t !== "").join(" | ");
				const correct = q.options.filter((o) => o.correct).map((o) => o.text).join(" | ");
				lines.push(
					`${n}. Cell ${cell.id} (mcq): "${truncate(q.prompt, 200)}" — chose: "${chose}" — ${
						r.correct ? "correct" : "incorrect"
					}; correct: "${correct}"`,
				);
			} else if (q.type === "short" && r.type === "short") {
				lines.push(
					`${n}. Cell ${cell.id} (short): "${q.prompt}" — answered: \`${r.input}\` — ${
						r.correct ? "correct" : "incorrect"
					}; key: ${q.answers.join(", ")}`,
				);
			} else if (q.type === "free" && r.type === "free") {
				lines.push(`${n}. Cell ${cell.id} (free): "${q.prompt}" — wrote:`);
				for (const line of r.text.split("\n")) lines.push(`   ${line}`);
				lines.push(`   → Grade this with grade_response before writing feedback.`);
			}
		});
		lines.push(
			"Give brief, targeted feedback on the mistakes (and confirm what was right in one line), then continue the lesson or offer next steps.",
		);
		return { message: lines.join("\n"), parentId: questions[0]?.parentId };
	}

	private async startAnswersTurn(turnId: string): Promise<void> {
		const { message, parentId } = this.buildAnswersMessage(turnId);
		const turn: Turn = {
			id: newId("t_"),
			kind: "answers",
			parentId,
			status: "running",
			activity: [],
		};
		this.turn = turn;
		this.notebook.turns[turn.id] = turn;
		this.broadcast({ type: "turn", turn });

		let omp: OmpLike;
		try {
			omp = await this.ensureOmp();
		} catch (error) {
			await this.finishTurn({ status: "error", error: error instanceof Error ? error.message : String(error) });
			return;
		}
		await this.runPrompt(omp, message);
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
				// EOF lets OMP flush its session before a new prompt process resumes the same directory.
				// A status read may be mid-startup; that process carries the old prompt too.
				const live = this.omp ?? (await this.ompStarting?.catch(() => null));
				await live?.close();
				this.omp = null;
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

	addQuestion(q: Question): CellId {
		const turn = this.turn;
		const turnId = turn?.id ?? Object.keys(this.notebook.turns).at(-1) ?? newId("t_");
		if (this.currentContentId) {
			const cell = this.notebook.cells.find((c) => c.id === this.currentContentId);
			if (cell && cell.kind === "content" && cell.status === "streaming") cell.status = "done";
			this.currentContentId = null;
		}
		const cell: Extract<Cell, { kind: "question" }> = {
			id: newId("c_"),
			createdAt: new Date().toISOString(),
			turnId,
			parentId: turn?.parentId,
			kind: "question",
			question: q,
		};
		this.notebook.cells.push(cell);
		void this.save();
		this.broadcast({ type: "cell", cell });
		return cell.id;
	}

	recordFeedback(
		cellId: string,
		verdict: "correct" | "partial" | "incorrect",
		feedback: string,
	): { ok: true } | { ok: false; error: string } {
		const cell = this.notebook.cells.find((c) => c.id === cellId);
		if (!cell || cell.kind !== "question" || cell.question.type !== "free") {
			return { ok: false, error: `No free-response question with id ${cellId}` };
		}
		const response = cell.response;
		if (response === undefined || response.type !== "free") {
			return { ok: false, error: `Question ${cellId} has no answer yet` };
		}
		response.feedback = { verdict, markdown: feedback };
		void this.save();
		this.broadcast({ type: "cell", cell });
		return { ok: true };
	}

	killOmp(): void {
		this.omp?.kill();
		this.omp = null;
	}
}
