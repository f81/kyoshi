/** Browser-safe shared types (step 3 of KYOSHI_PLAN.md). */

import type { ContentCell } from "./cells/content.ts";
import type { PromptCell } from "./cells/prompt.ts";
import type { QuestionCell } from "./cells/question.ts";

/** "c_" + Date.now().toString(36) + "_" + 6 random hex; notebook ids use "nb_" + same. */
export type CellId = string;

export type TeachingMode = "standard" | "adhd";

export interface NotebookMeta {
	id: string;
	title: string;
	teachingMode: TeachingMode;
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

/** One selectable model from omp's catalog. `efforts` is empty for models without thinking levels. */
export interface AgentModel extends AgentModelRef {
	name: string;
	efforts: string[];
}

/** Live omp state for a notebook, as read from `get_state`. */
export interface AgentStatus {
	model: (AgentModelRef & { name: string }) | null;
	/** null when the live model has no thinking level. */
	thinking: string | null;
	/** Levels accepted for the live model, "off" first. */
	thinkingLevels: string[];
	fast: { enabled: boolean; active: boolean };
	context: { tokens: number; window: number; percent: number } | null;
	prefs: AgentPrefs;
	defaults: AgentDefaults;
}

/** Workspace-wide defaults from .kyoshi/config.json. `model` is "provider/id" or null for omp's own default. */
export interface AgentDefaults {
	model: string | null;
	thinking: string;
}

export interface Turn {
	id: string;
	kind: "prompt" | "answers";
	parentId?: CellId;
	status: "running" | "completed" | "aborted" | "error";
	error?: string;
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
export type Cell = PromptCell | ContentCell | QuestionCell;

export type ServerEvent =
	| { type: "snapshot"; notebook: Notebook }
	| { type: "cell"; cell: Cell }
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
