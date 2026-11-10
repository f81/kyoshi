/** Live notebook state over the plan step 9 SSE stream. `snapshot` replaces
 * state; `cell` and `turn` upsert by id; `meta` updates notebook metadata;
 * `agent` replaces the live model/effort status (first read via GET, which
 * starts the agent). Reconnection relies on EventSource's built-in retry (the
 * server resends a snapshot each time). */
import { useEffect, useRef, useState } from "react";
import type { AgentStatus, Cell, Notebook, NotebookMeta, ServerEvent, TeachingMode, Turn } from "@shared/types";
import { AGENT_NOT_CONFIGURED } from "@shared/workspace-agent";
import { getAgent, patchNotebook } from "./api";

/** Replaces a known cell; inserts a new one after `after` (null = first),
 * appending when no position is given or the predecessor is unknown. */
function upsertCellIn(cells: Cell[], cell: Cell, after?: string | null): Cell[] {
	const i = cells.findIndex((c) => c.id === cell.id);
	const next = cells.slice();
	if (i >= 0) next[i] = cell;
	else if (after === null) next.unshift(cell);
	else {
		const prev = after === undefined ? -1 : cells.findIndex((c) => c.id === after);
		if (prev < 0) next.push(cell);
		else next.splice(prev + 1, 0, cell);
	}
	return next;
}

export function useNotebook(id: string | null): {
	notebook: Notebook | null;
	upsertCell: (cell: Cell) => void;
	setTeachingMode: (mode: TeachingMode) => Promise<void>;
	modeSaving: boolean;
	modeError: string | null;
	agent: AgentStatus | null;
	agentError: string | null;
	setAgent: (agent: AgentStatus) => void;
	refreshAgent: () => Promise<void>;
} {
	const [notebook, setNotebook] = useState<Notebook | null>(null);
	const [modeSaving, setModeSaving] = useState(false);
	const [modeError, setModeError] = useState<string | null>(null);
	const [agent, setAgentState] = useState<{ id: string; status: AgentStatus } | null>(null);
	const [agentError, setAgentError] = useState<{ id: string; message: string } | null>(null);
	const activeId = useRef(id);
	const modeRequest = useRef<object | null>(null);
	activeId.current = id;

	const refreshAgent = async () => {
		if (!id) return;
		setAgentState(null);
		setAgentError(null);
		try {
			const status = await getAgent(id);
			if (activeId.current === id) setAgentState({ id, status });
		} catch (error) {
			if (activeId.current !== id) return;
			setAgentState(null);
			const code = error && typeof error === "object" && "error" in error && typeof error.error === "string" ? error.error : null;
			const message = code === AGENT_NOT_CONFIGURED
				? "no agent chosen yet. Pick one in workspace settings."
				: code ?? "Couldn’t reach the agent.";
			setAgentError({ id, message });
		}
	};

	const upsertCell = (cell: Cell) => {
		setNotebook((nb) => (nb?.id === id ? { ...nb, cells: upsertCellIn(nb.cells, cell) } : nb));
	};

	const setTeachingMode = async (teachingMode: TeachingMode) => {
		if (!id || notebook?.id !== id || modeRequest.current || notebook.teachingMode === teachingMode) return;
		if (Object.values(notebook.turns).some((turn) => turn.status === "running")) return;
		const request = {};
		modeRequest.current = request;
		setModeSaving(true);
		setModeError(null);
		try {
			const meta = await patchNotebook(id, { teachingMode });
			if (activeId.current !== id || modeRequest.current !== request) return;
			setNotebook((nb) => (nb?.id === meta.id ? { ...nb, ...meta } : nb));
		} catch (err) {
			if (activeId.current !== id || modeRequest.current !== request) return;
			const status = err && typeof err === "object" && "status" in err ? err.status : null;
			setModeError(status === 409
				? "Kyoshi is still answering. Try changing mode after this reply."
				: status === null
					? "Can’t reach Kyoshi. Is kyoshi serve still running?"
					: "Couldn’t save ADHD mode. Try again.");
		} finally {
			if (activeId.current === id && modeRequest.current === request) {
				modeRequest.current = null;
				setModeSaving(false);
			}
		}
	};

	useEffect(() => {
		setNotebook(null);
		setModeSaving(false);
		setModeError(null);
		modeRequest.current = null;
		let alive = true;
		if (!id) return;
		getAgent(id).then(
			(status) => {
				// An SSE `agent` event may already hold fresher state.
				if (alive) setAgentState((prev) => (prev?.id === id ? prev : { id, status }));
			},
			(err: { error?: string }) => {
				if (alive) setAgentError({ id, message: err?.error ?? "Couldn’t reach the agent." });
			},
		);
		const source = new EventSource(`/api/notebooks/${id}/events`);
		source.onmessage = (message) => {
			if (!alive || activeId.current !== id) return;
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
						nb ? { ...nb, cells: upsertCellIn(nb.cells, event.cell, event.after) } : nb,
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
					setNotebook((nb) => (nb?.id === meta.id ? { ...nb, ...meta } : nb));
					break;
				}
				case "agent":
					setAgentState({ id, status: event.agent });
					setAgentError(null);
					break;
			}
		};
		return () => {
			alive = false;
			modeRequest.current = null;
			source.close();
		};
	}, [id]);

	const current = notebook?.id === id;
	return {
		notebook: current ? notebook : null,
		upsertCell,
		setTeachingMode,
		modeSaving: current && modeSaving,
		modeError: current ? modeError : null,
		agent: agent?.id === id ? agent.status : null,
		agentError: agentError?.id === id ? agentError.message : null,
		refreshAgent,
		setAgent: (status) => {
			if (id) {
				setAgentState({ id, status });
				setAgentError(null);
			}
		},
	};
}
