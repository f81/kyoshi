/** Kyoshi web app: fixed top bar, left rail (notebooks + outline), the
 * notebook column with cells and threads, the pinned composer and the
 * right source drawer. Selection inside a cell offers "Ask about this". */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Cell, CellId } from "@shared/types";
import { extractOutline } from "@shared/outline";
import { createNotebook, listWorkspace, patchNotebook, postResponse, type WorkspaceInfo } from "./api";
import { useNotebook } from "./useNotebook";
import { SourceOpenContext } from "./source-context";
import { NotebookActionsContext } from "./actions";
import { AskAnchor, cellSourceText, rootIdOf } from "./ask";
import { TopBar } from "./components/TopBar";
import { LeftRail } from "./components/LeftRail";
import { SourceDrawer, type OpenSource } from "./components/SourceDrawer";
import { Composer } from "./components/Composer";
import { CellContent, CellFrame } from "./cells/CellFrame";
import { ActivityLine } from "./cells/ActivityLine";
import { Thread } from "./cells/Thread";

// Theme before first paint of the app tree.
if (localStorage.getItem("theme") === "dark") {
	document.documentElement.classList.add("dark");
}

function notebookIdFromHash(): string | null {
	const match = /^#\/nb\/(.+)$/.exec(location.hash);
	return match ? match[1] : null;
}

export function App() {
	const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
	const [id, setId] = useState<string | null>(notebookIdFromHash());
	const [anchor, setAnchor] = useState<AskAnchor | null>(null);
	const [drawer, setDrawer] = useState<OpenSource | null>(null);
	const [railOpen, setRailOpen] = useState(false);
	const [selectionPopup, setSelectionPopup] = useState<
		{ x: number; y: number; cellId: CellId; text: string } | null
	>(null);

	const { notebook, upsertCell } = useNotebook(id);

	const openSource = useCallback((path: string, fragment?: string) => {
		setDrawer({ path, fragment });
	}, []);

	// Workspace listing; refreshed whenever the selected notebook changes.
	useEffect(() => {
		let alive = true;
		listWorkspace()
			.then((ws) => {
				if (alive) setWorkspace(ws);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, [id]);

	// Empty hash → newest notebook, creating one if none exist.
	useEffect(() => {
		if (notebookIdFromHash()) return;
		let alive = true;
		listWorkspace()
			.then(async (ws) => {
				const newest = [...ws.notebooks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
				const target = newest ?? (await createNotebook());
				if (alive) location.hash = `#/nb/${target.id}`;
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	useEffect(() => {
		const onHash = () => setId(notebookIdFromHash());
		window.addEventListener("hashchange", onHash);
		return () => window.removeEventListener("hashchange", onHash);
	}, []);

	const cells = notebook?.cells ?? [];
	const byId = useMemo(() => new Map(cells.map((c) => [c.id, c])), [cells]);
	const outline = useMemo(
		() => (notebook ? extractOutline(notebook) : []),
		[notebook],
	);

	// Thread grouping: top-level cells in order, children under each root.
	const topLevel = cells.filter((c) => !c.parentId);
	const childrenOf = useMemo(() => {
		const map = new Map<CellId, Cell[]>();
		for (const cell of cells) {
			if (!cell.parentId) continue;
			const list = map.get(cell.parentId);
			if (list) list.push(cell);
			else map.set(cell.parentId, [cell]);
		}
		return map;
	}, [cells]);
	const indexOfCell = useMemo(() => {
		const map = new Map<CellId, number>();
		topLevel.forEach((cell, i) => map.set(cell.id, i + 1));
		return map;
	}, [topLevel]);

	// First assistant (content/question) cell of each turn, for activity lines.
	const firstAssistantOfTurn = useMemo(() => {
		const map = new Map<string, string>();
		for (const cell of cells) {
			if (cell.kind === "prompt") continue;
			if (!map.has(cell.turnId)) map.set(cell.turnId, cell.id);
		}
		return map;
	}, [cells]);
	const streamingTurns = useMemo(() => {
		const set = new Set<string>();
		for (const cell of cells) {
			if (cell.kind === "content" && cell.status === "streaming") set.add(cell.turnId);
		}
		return set;
	}, [cells]);
	const running = useMemo(
		() => Object.values(notebook?.turns ?? {}).some((t) => t.status === "running"),
		[notebook],
	);

	// Auto-scroll only when already within 200px of the bottom.
	useEffect(() => {
		const nearBottom =
			window.innerHeight + window.scrollY >= document.body.scrollHeight - 200;
		if (nearBottom) window.scrollTo({ top: document.body.scrollHeight });
	}, [cells.length]);

	// Floating "Ask about this" on text selection inside a cell.
	useEffect(() => {
		const onUp = () => {
			const sel = window.getSelection();
			if (!sel || sel.isCollapsed || !notebook) {
				setSelectionPopup(null);
				return;
			}
			const text = sel.toString().trim();
			const node = sel.anchorNode;
			if (!text || !node) {
				setSelectionPopup(null);
				return;
			}
			const element = node instanceof Element ? node : node.parentElement;
			const section = element?.closest("section[id^='cell-']");
			if (!section) {
				setSelectionPopup(null);
				return;
			}
			const cellId = section.id.slice("cell-".length);
			if (!byId.has(cellId)) {
				setSelectionPopup(null);
				return;
			}
			const rect = sel.getRangeAt(0).getBoundingClientRect();
			setSelectionPopup({ x: rect.left + rect.width / 2, y: rect.bottom, cellId, text });
		};
		document.addEventListener("mouseup", onUp);
		return () => document.removeEventListener("mouseup", onUp);
	}, [byId, notebook]);

	// Outline active anchor via IntersectionObserver.
	const [activeAnchor, setActiveAnchor] = useState<string | null>(null);
	useEffect(() => {
		if (outline.length === 0) return;
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting) {
						setActiveAnchor(entry.target.id);
						break;
					}
				}
			},
			{ rootMargin: "-64px 0px -70% 0px" },
		);
		for (const item of outline) {
			const el = document.getElementById(item.anchor);
			if (el) observer.observe(el);
		}
		return () => observer.disconnect();
	}, [outline, cells]);

	const navigateTo = (anchorId: string) => {
		const el = document.getElementById(anchorId);
		if (!el) return;
		el.scrollIntoView({ behavior: "smooth", block: "start" });
		el.classList.add("cell-flash");
		window.setTimeout(() => el.classList.remove("cell-flash"), 800);
	};

	const actions = useMemo(
		() => ({
			ask: (cell: Cell) => {
				const root = rootIdOf(cell, byId);
				setAnchor({ parentId: root, quote: { cellId: cell.id, text: cellSourceText(cell) } });
			},
			askSelection: (cellId: string, text: string) => {
				const cell = byId.get(cellId);
				if (!cell) return;
				setAnchor({ parentId: rootIdOf(cell, byId), quote: { cellId, text } });
			},
			respond: (cellId: string, response:
				| { type: "mcq"; selected: number[] }
				| { type: "short"; input: string }
				| { type: "free"; text: string }) => {
				if (!id) return;
				postResponse(id, cellId, response)
					.then(upsertCell)
					.catch(() => {});
			},
			setAnchor,
		}),
		[byId, id, upsertCell],
	);

	const createNew = () => {
		createNotebook()
			.then((nb) => {
				location.hash = `#/nb/${nb.id}`;
				setRailOpen(false);
			})
			.catch(() => {});
	};

	const rename = (nbId: string, title: string) => {
		patchNotebook(nbId, title)
			.then(() => listWorkspace())
			.then(setWorkspace)
			.catch(() => {});
	};

	return (
		<div className="chrome app-root">
			<div className="grid-bg" aria-hidden="true" />
			<SourceOpenContext.Provider value={openSource}>
				<NotebookActionsContext.Provider value={actions}>
					<TopBar name={workspace?.name ?? ""} onToggleRail={() => setRailOpen((v) => !v)} />
					<div className={`rail-backdrop ${railOpen ? "rail-backdrop-open" : ""}`} onClick={() => setRailOpen(false)} />
					<LeftRail
						notebooks={workspace?.notebooks ?? []}
						activeId={id}
						outline={outline}
						activeAnchor={activeAnchor}
						onNavigate={(item) => {
							navigateTo(item.anchor);
							setRailOpen(false);
						}}
						onNew={createNew}
						onRename={rename}
						onClose={() => setRailOpen(false)}
						open={railOpen}
					/>
					<main className="notebook-main">
						<div className="notebook-column">
							{notebook === null ? (
								<div className="notebook-empty">Loading…</div>
							) : (
								<>
									<h1 className="notebook-title">{notebook.title}</h1>
									<div className="cells">
										{topLevel.map((cell, i) => {
											const turn = notebook.turns[cell.turnId];
											const threadCells = childrenOf.get(cell.id) ?? [];
											const isFirstAssistant =
												cell.kind !== "prompt" &&
												firstAssistantOfTurn.get(cell.turnId) === cell.id;
											const thinking =
												turn?.status === "running" &&
												!streamingTurns.has(cell.turnId);
											return (
												<div key={cell.id}>
													<CellFrame cell={cell} index={i + 1}>
														{isFirstAssistant && turn && turn.kind !== "prompt" && (
															<ActivityLine turn={turn} thinking={thinking} />
														)}
														<CellContent
															cell={cell}
															turnError={turn?.status === "error" ? turn.error : undefined}
														/>
													</CellFrame>
													{threadCells.length > 0 && (
														<Thread
															root={cell}
															cells={threadCells}
															turns={notebook.turns}
															firstAssistantOfTurn={firstAssistantOfTurn}
														/>
													)}
												</div>
											);
										})}
									</div>
									<Composer
										notebookId={notebook.id}
										anchor={anchor}
										indexOfCell={indexOfCell}
										onClearAnchor={() => setAnchor(null)}
										running={running}
									/>
								</>
							)}
						</div>
					</main>
					<SourceDrawer open={drawer} onClose={() => setDrawer(null)} onOpen={(path) => openSource(path)} />
					{selectionPopup && (
						<button
							type="button"
							className="ask-selection-btn ghost-btn"
							style={{ left: selectionPopup.x, top: selectionPopup.y + 6 }}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => {
								actions.askSelection(selectionPopup.cellId, selectionPopup.text);
								setSelectionPopup(null);
								window.getSelection()?.removeAllRanges();
							}}
						>
							Ask about this
						</button>
					)}
				</NotebookActionsContext.Provider>
			</SourceOpenContext.Provider>
		</div>
	);
}
