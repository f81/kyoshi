/** Browser-safe shared types (step 3 of KYOSHI_PLAN.md). */

import type { ContentCell } from "./cells/content.ts";
import type { PromptCell } from "./cells/prompt.ts";
import type { QuestionCell } from "./cells/question.ts";
import type { SlideCell } from "./cells/slide.ts";
import type { TensorCell } from "./cells/tensor.ts";

/** "c_" + Date.now().toString(36) + "_" + 6 random hex; notebook ids use "nb_" + same. */
export type CellId = string;

export type TeachingMode = "standard" | "adhd";

/** A notebook scrolls through every cell; a deck shows one slide at a time. Fixed at creation. */
export type NotebookFormat = "notebook" | "deck";

export interface NotebookMeta {
	id: string;
	title: string;
	teachingMode: TeachingMode;
	format: NotebookFormat;
	createdAt: string;
	updatedAt: string;
}

export interface Notebook extends NotebookMeta {
	version: 1;
	cells: Cell[];
	turns: Record<string, Turn>;
	/** Per-notebook agent overrides; absent fields fall back to the workspace config. */
	agent?: AgentPrefs;
}

export interface AgentModelRef {
	provider: string;
	id: string;
}

export interface AgentPrefs {
	model?: AgentModelRef;
	thinking?: string;
	fast?: boolean;
}

/** One model advertised by the connected agent. */
export interface AgentModel extends AgentModelRef {
	name: string;
	efforts: string[];
}

/** A slash command the connected agent advertises; sent as `/name input` prompt text. */
export interface AgentCommand {
	name: string;
	description: string;
	/** Placeholder for the text typed after the name, when the command takes input. */
	hint?: string;
}

/** Live state for a notebook's connected agent. */
export interface AgentStatus {
	/** Controls supported by the connected agent. */
	capabilities?: { models: boolean; thinking: boolean; fast: boolean };
	model: (AgentModelRef & { name: string }) | null;
	/** null when the live model has no thinking level. */
	thinking: string | null;
	/** Levels accepted for the live model, "off" first. */
	thinkingLevels: string[];
	fast: { enabled: boolean; active: boolean };
	context: { tokens: number; window: number; percent: number } | null;
	/** Slash commands the agent currently advertises; empty when it advertises none. */
	commands: AgentCommand[];
	prefs: AgentPrefs;
	defaults: AgentDefaults;
}

/** Workspace defaults; model is an agent provider followed by its opaque model id. */
export interface AgentDefaults {
	model: string | null;
	thinking: string;
}

export interface Turn {
	id: string;
	/** `continue`: the learner pressed Continue/Skip on a deck's last slide (no prompt cell). */
	kind: "prompt" | "answers" | "continue";
	parentId?: CellId;
	/** An Ask revision updates this existing cell instead of creating a thread.
	 * `previous` is the revisable source it replaced, kept so the web app can mark what changed. */
	edit?: { cellId: CellId; quote?: string; request: string; updated?: boolean; previous?: string };
	/** An answers turn reports this answered question cell; its cells are placed right below it. */
	after?: CellId;
	status: "running" | "completed" | "aborted" | "error";
	error?: string;
	/** Legacy (whole-set answers turns): every question of this turn was reported. */
	answersReported?: boolean;
	activity: {
		toolCallId: string;
		tool: string;
		label: string;
		status: "running" | "done" | "error";
	}[];
}

export interface CellBase {
	id: CellId;
	createdAt: string;
	turnId: string;
	parentId?: CellId;
}

/** Every cell kind; each is defined in `src/shared/cells/<kind>.ts`. */
export type Cell = PromptCell | ContentCell | QuestionCell | TensorCell | SlideCell;

export type ServerEvent =
	| { type: "snapshot"; notebook: Notebook }
	/** `after` is the preceding cell in notebook order (null = first); clients insert new cells there. */
	| { type: "cell"; cell: Cell; after?: CellId | null }
	| { type: "turn"; turn: Turn }
	| { type: "meta"; meta: NotebookMeta }
	| { type: "agent"; agent: AgentStatus };

/** New ids in the documented format: prefix + timestamp36 + "_" + 6 hex chars. */
export function newId(prefix: string): string {
	return (
		prefix +
		Date.now().toString(36) +
		"_" +
		Array.from({ length: 6 }, () => Math.floor(Math.random() * 16).toString(16)).join("")
	);
}
