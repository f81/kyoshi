/** Browser-safe shared types (step 3 of KYOSHI_PLAN.md). */

/** "c_" + Date.now().toString(36) + "_" + 6 random hex; notebook ids use "nb_" + same. */
export type CellId = string;

export interface NotebookMeta {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
}

export interface Notebook extends NotebookMeta {
	version: 1;
	cells: Cell[];
	turns: Record<string, Turn>;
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
	| { type: "meta"; meta: NotebookMeta };

/** New ids in the documented format: prefix + timestamp36 + "_" + 6 hex chars. */
export function newId(prefix: string): string {
	return (
		prefix +
		Date.now().toString(36) +
		"_" +
		Array.from({ length: 6 }, () => Math.floor(Math.random() * 16).toString(16)).join("")
	);
}
