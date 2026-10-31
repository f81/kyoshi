/** Browser-safe shared types (step 3 of KYOSHI_PLAN.md). */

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

export type Cell =
	| (CellBase & {
			kind: "prompt";
			text: string;
			quote?: { cellId: CellId; text: string };
	  })
	| (CellBase & {
			kind: "content";
			markdown: string;
			status: "streaming" | "done" | "aborted" | "error";
	  })
	| (CellBase & {
			kind: "question";
			question: Question;
			response?: QuestionResponse;
	  });

export type Question =
	| {
			type: "mcq";
			prompt: string;
			options: { text: string; correct: boolean }[];
			explanation: string;
	  }
	| {
			type: "short";
			prompt: string;
			answers: string[];
			tolerance?: { abs: number } | { rel: number };
			log?: "e" | "2" | "10";
			explanation: string;
	  }
	| {
			type: "free";
			prompt: string;
			rubric: string;
			modelAnswer: string;
	  };

export type QuestionResponse =
	| { type: "mcq"; selected: number[]; correct: boolean; at: string }
	| { type: "short"; input: string; correct: boolean; at: string }
	| {
			type: "free";
			text: string;
			at: string;
			feedback?: { verdict: "correct" | "partial" | "incorrect"; markdown: string };
	  };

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
