/** Live notebook state over the plan step 9 SSE stream. `snapshot` replaces
 * state; `cell` and `turn` upsert by id; `meta` updates the title.
 * Reconnection relies on EventSource's built-in retry (the server resends a
 * snapshot each time). */
import { useEffect, useState } from "react";
import type { Cell, Notebook, NotebookMeta, ServerEvent, Turn } from "@shared/types";

function upsertCellIn(cells: Cell[], cell: Cell): Cell[] {
	const i = cells.findIndex((c) => c.id === cell.id);
	if (i === -1) return [...cells, cell];
	const next = cells.slice();
	next[i] = cell;
	return next;
}

export function useNotebook(id: string | null): {
	notebook: Notebook | null;
	upsertCell: (cell: Cell) => void;
} {
	const [notebook, setNotebook] = useState<Notebook | null>(null);

	const upsertCell = (cell: Cell) => {
		setNotebook((nb) => (nb ? { ...nb, cells: upsertCellIn(nb.cells, cell) } : nb));
	};

	useEffect(() => {
		setNotebook(null);
		if (!id) return;
		const source = new EventSource(`/api/notebooks/${id}/events`);
		source.onmessage = (message) => {
			let event: ServerEvent;
			try {
				event = JSON.parse(message.data) as ServerEvent;
			} catch {
				return;
			}
			switch (event.type) {
				case "snapshot":
					setNotebook(event.notebook);
					break;
				case "cell":
					setNotebook((nb) =>
						nb ? { ...nb, cells: upsertCellIn(nb.cells, event.cell) } : nb,
					);
					break;
				case "turn": {
					const turn: Turn = event.turn;
					setNotebook((nb) =>
						nb ? { ...nb, turns: { ...nb.turns, [turn.id]: turn } } : nb,
					);
					break;
				}
				case "meta": {
					const meta: NotebookMeta = event.meta;
					setNotebook((nb) => (nb ? { ...nb, title: meta.title, updatedAt: meta.updatedAt } : nb));
					break;
				}
			}
		};
		return () => source.close();
	}, [id]);

	return { notebook, upsertCell };
}
