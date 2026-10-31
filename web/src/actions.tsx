/** Notebook-level actions passed down to cells via context. */
import { createContext, useContext } from "react";
import type { Cell } from "@shared/types";
import type { AskAnchor } from "./ask";

export interface NotebookActions {
	/** Prevent teacher-backed submissions while the next reply's mode is saving. */
	modeSaving: boolean;
	/** Ask about a cell: anchors the composer to a quote of it. */
	ask: (cell: Cell) => void;
	/** Ask about an arbitrary selection inside a cell. */
	askSelection: (cellId: string, text: string) => void;
	/** Submit a question response; the returned cell replaces state. */
	respond: (cellId: string, response:
		| { type: "mcq"; selected: number[] }
		| { type: "short"; input: string }
		| { type: "free"; text: string }) => void;
	/** Anchor the composer to reply inside a thread. */
	setAnchor: (anchor: AskAnchor | null) => void;
}

export const NotebookActionsContext = createContext<NotebookActions>({
	modeSaving: false,
	ask: () => {},
	askSelection: () => {},
	respond: () => {},
	setAnchor: () => {},
});

export function useNotebookActions(): NotebookActions {
	return useContext(NotebookActionsContext);
}
