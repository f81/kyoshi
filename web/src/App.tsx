/** Kyoshi web app: the sidebar (course, notebooks, contents, course
 * files), the notebook column with its header, cells and threads, the
 * composer (inline in the empty state, docked otherwise) and a coordinated
 * file preview pane. Selection inside a cell offers "Ask about this". */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QuestionAnswer } from "@shared/cells/question";
import type { Cell, CellId, NotebookFormat, Turn } from "@shared/types";
import { extractOutline } from "@shared/outline";
import { createNotebook, getWorkspaceSettings, listSources, listWorkspace, patchNotebook, postResponse, type WorkspaceInfo } from "./api";
import { useNotebook } from "./useNotebook";
import { SourceOpenContext } from "./source-context";
import { isFolderPath } from "./source-mentions";
import { NotebookActionsContext } from "./actions";
import { AskAnchor, rootIdOf } from "./ask";
import { Header } from "./components/Header";
import { LeftRail } from "./components/LeftRail";
import { SourcePane, savedSourcePane, saveSourcePane, type SourcePaneState, type SourcePaneTab } from "./components/SourcePane";
import { WorkspacePanes } from "./components/WorkspacePanes";
import { WorkspaceSettings } from "./components/WorkspaceSettings";
import { Composer } from "./components/Composer";
import type { MentionInputHandle } from "./components/MentionInput";
import { EmptyState } from "./components/EmptyState";
import { CellContent, CellFrame } from "./cells/CellFrame";
import { ActivityLine } from "./cells/ActivityLine";
import { Thread } from "./cells/Thread";
import { CellRevisionContext, type RevisionSubmission } from "./cells/CellRevision";
import { SearchPalette } from "./components/SearchPalette";
import { DeckView, slideOfCell, useDeckPosition } from "./deck/DeckView";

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
	const [sourceCount, setSourceCount] = useState<number | null>(null);
	const [id, setId] = useState<string | null>(notebookIdFromHash());
	const [anchor, setAnchor] = useState<AskAnchor | null>(null);
	const [draft, setDraft] = useState("");
	const [revisionSubmission, setRevisionSubmission] = useState<RevisionSubmission | null>(null);
	const composerRef = useRef<MentionInputHandle>(null);
	// App outlives notebook switches, so the pane follows the learner across
	// notebooks; localStorage carries it across reloads, per workspace root.
	const [sourcePane, setSourcePane] = useState<SourcePaneState | null>(null);
	const workspaceRoot = workspace?.root ?? null;
	const restoredRoot = useRef<string | null>(null);
	useEffect(() => {
		if (!workspaceRoot) return;
		// First time this root is known: restore its saved pane (unless the learner
		// already opened one) instead of overwriting it with the initial state.
		if (restoredRoot.current !== workspaceRoot) {
			restoredRoot.current = workspaceRoot;
			const saved = sourcePane ? null : savedSourcePane(workspaceRoot);
			if (saved) {
				setSourcePane(saved);
				return;
			}
		}
		saveSourcePane(workspaceRoot, sourcePane);
	}, [workspaceRoot, sourcePane]);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const notebookRef = useRef<HTMLElement>(null);
	const nearBottom = useRef(true);
	const [railOpen, setRailOpen] = useState(false);
	const [railCollapsed, setRailCollapsed] = useState(() => {
		try { return localStorage.getItem("kyoshi.navigation-collapsed") === "1"; } catch { return false; }
	});
	// Docked sidebar (≥1024px) folds away; below that it is an overlay drawer.
	const toggleRail = useCallback(() => {
		if (!window.matchMedia("(min-width: 1024px)").matches) {
			setRailOpen((v) => !v);
			return;
		}
		setRailCollapsed((v) => !v);
	}, []);
	useEffect(() => {
		try { localStorage.setItem("kyoshi.navigation-collapsed", railCollapsed ? "1" : "0"); } catch { /* Storage may be disabled. */ }
	}, [railCollapsed]);
	// Privacy: the notebook title can be hidden from the header on this browser.
	const [showTitle, setShowTitle] = useState(() => {
		try { return localStorage.getItem("kyoshi.hide-title") !== "1"; } catch { return true; }
	});
	useEffect(() => {
		try { localStorage.setItem("kyoshi.hide-title", showTitle ? "0" : "1"); } catch { /* Storage may be disabled. */ }
	}, [showTitle]);
	const [searchOpen, setSearchOpen] = useState(false);
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
			const key = event.key.toLowerCase();
			if (key === "b") {
				event.preventDefault();
				toggleRail();
			} else if (key === "k") {
				event.preventDefault();
				setSearchOpen((v) => !v);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [toggleRail]);
	const [selectionPopup, setSelectionPopup] = useState<
		{ x: number; y: number; cellId: CellId; text: string } | null
	>(null);

	const { notebook, upsertCell, setTeachingMode, modeSaving, modeError, agent, agentError, setAgent, refreshAgent } = useNotebook(id);

	const openSource = useCallback((path: string, fragment?: string) => {
		// A folder reference browses that folder, keeping any open file's tab.
		if (isFolderPath(path)) setSourcePane((pane) => ({ source: pane?.source ?? null, tab: "sources", folder: { path: path.slice(0, -1) } }));
		else setSourcePane({ source: { path, fragment }, tab: "file" });
	}, []);
	const browseSources = useCallback(() => {
		setSourcePane({ source: null, tab: "sources" });
		setRailOpen(false);
	}, []);
	const closeSourcePane = useCallback(() => setSourcePane(null), []);
	const setSourceTab = useCallback((tab: SourcePaneTab) => setSourcePane((pane) => pane && { ...pane, tab }), []);

	useEffect(() => {
		let alive = true;
		listSources()
			.then((res) => {
				if (alive) setSourceCount(res.files.length);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	// Workspace listing; refreshed when the selected notebook or its title
	// changes (the server auto-titles a notebook from its first prompt).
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
	}, [id, notebook?.title]);

	// A workspace with no agent yet opens the agent picker once on load.
	useEffect(() => {
		let alive = true;
		getWorkspaceSettings()
			.then((settings) => {
				if (alive && settings.agentCommand === null) setSettingsOpen(true);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	// An ask anchor belongs to the notebook it was set in.
	useEffect(() => {
		setAnchor(null);
		setRevisionSubmission(null);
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

	const deck = notebook?.format === "deck";
	const deckPosition = useDeckPosition(notebook);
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
	const revisions = useMemo(() => {
		const map = new Map<string, Turn>();
		for (const turn of Object.values(notebook?.turns ?? {})) {
			if (turn.edit) map.set(turn.edit.cellId, turn);
		}
		return map;
	}, [notebook?.turns]);
	const running = useMemo(
		() => Object.values(notebook?.turns ?? {}).some((t) => t.status === "running"),
		[notebook],
	);
	// A running turn with no assistant cell yet: shown as a "Thinking…" row
	// where its reply will appear (below its anchor, its thread, or the end).
	const pendingTurn = useMemo<Turn | undefined>(
		() =>
			Object.values(notebook?.turns ?? {}).find(
				(t) => t.status === "running" && !t.edit && !firstAssistantOfTurn.has(t.id),
			),
		[notebook, firstAssistantOfTurn],
	);
	// Top-level "Thinking…" row: below the answered questions for an in-place
	// answers turn, else at the end of the notebook.
	const pendingAfter =
		pendingTurn && !pendingTurn.parentId
			? topLevel.some((c) => c.id === pendingTurn.after) ? pendingTurn.after : "end"
			: undefined;

	// Auto-scroll only when already within 200px of the bottom and the notebook
	// grew at the end (in-place replies higher up must not move the view).
	const lastCellId = cells.at(-1)?.id;
	useEffect(() => {
		const pane = notebookRef.current;
		if (pane && nearBottom.current && !deck) pane.scrollTo({ top: pane.scrollHeight });
	}, [lastCellId, deck]);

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
			{ root: notebookRef.current, rootMargin: "-64px 0px -70% 0px" },
		);
		for (const item of outline) {
			const el = document.getElementById(item.anchor);
			if (el) observer.observe(el);
		}
		return () => observer.disconnect();
	}, [outline, cells]);

	const navigateTo = (anchorId: string) => {
		if (deck) {
			// Only the viewed slide is rendered: select the slide holding the anchor first.
			const cellId = anchorId.startsWith("cell-") ? anchorId.slice("cell-".length) : anchorId.replace(/-h\d+$/, "");
			const slide = slideOfCell(deckPosition.slides, cellId);
			if (slide && slide.slide.id !== deckPosition.current?.slide.id) {
				deckPosition.go(slide.slide.id);
				window.setTimeout(() => navigateTo(anchorId), 60);
				return;
			}
		}
		const el = document.getElementById(anchorId);
		if (!el) return;
		el.scrollIntoView({ behavior: "smooth", block: "start" });
		el.classList.add("cell-flash");
		window.setTimeout(() => el.classList.remove("cell-flash"), 800);
	};

	const actions = useMemo(
		() => ({
			modeSaving,
			ask: (cell: Cell) => {
				const root = rootIdOf(cell, byId);
				setAnchor({ parentId: root, quote: { cellId: cell.id, text: "" } });
			},
			askSelection: (cellId: string, text: string) => {
				const cell = byId.get(cellId);
				if (!cell) return;
				setAnchor({ parentId: rootIdOf(cell, byId), quote: { cellId, text } });
			},
			respond: (cellId: string, response: QuestionAnswer) => {
				const written = response.type === "free" || (response.type === "parts" && response.answers.some((a) => a.type === "free"));
				if (!id || (modeSaving && written)) return;
				postResponse(id, cellId, response)
					.then(upsertCell)
					.catch(() => {});
			},
			setAnchor,
		}),
		[byId, id, upsertCell, modeSaving],
	);

	const createNew = (format: NotebookFormat = "notebook") => {
		createNotebook(format)
			.then((nb) => {
				location.hash = `#/nb/${nb.id}`;
				setRailOpen(false);
			})
			.catch(() => {});
	};

	const rename = (nbId: string, title: string) => {
		patchNotebook(nbId, { title })
			.then(() => listWorkspace())
			.then(setWorkspace)
			.catch(() => {});
	};

	const isEmpty = notebook !== null && cells.length === 0 && !running;
	const composer = notebook && (
		<Composer
			notebookId={notebook.id}
			text={draft}
			setText={setDraft}
			inputRef={composerRef}
			anchor={anchor}
			indexOfCell={indexOfCell}
			onClearAnchor={() => setAnchor(null)}
			running={running}
			modeSaving={modeSaving}
			docked={!isEmpty}
			agent={agent}
			agentError={agentError}
			onAgent={setAgent}
			onRevisionSubmission={setRevisionSubmission}
			onNeedAgent={() => setSettingsOpen(true)}
			slideId={deck ? deckPosition.current?.slide.id : undefined}
		/>
	);

	return (
		<div className="chrome app-root">
			<SourceOpenContext.Provider value={openSource}>
				<NotebookActionsContext.Provider value={actions}>
					<CellRevisionContext.Provider value={{ turns: revisions, submission: revisionSubmission }}>
					<div className={`rail-backdrop ${railOpen ? "rail-backdrop-open" : ""}`} onClick={() => setRailOpen(false)} />
					<WorkspacePanes navigation={<LeftRail
						courseName={workspace?.name ?? ""}
						sourceCount={sourceCount}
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
						onBrowseSources={browseSources}
						onClose={() => setRailOpen(false)}
						open={railOpen}
					/>} navigationCollapsed={railCollapsed} preview={sourcePane ? <SourcePane state={sourcePane} onClose={closeSourcePane} onOpen={openSource} onTab={setSourceTab} /> : null}>
					<main className="notebook-main" ref={notebookRef} onScroll={(event) => {
						const pane = event.currentTarget;
						nearBottom.current = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 200;
						setSelectionPopup(null);
					}}>
						<Header
							title={showTitle ? (notebook?.title ?? null) : null}
							onRename={(title) => notebook && rename(notebook.id, title)}
							onToggleRail={toggleRail}
							running={running}
							teachingMode={notebook?.teachingMode ?? "standard"}
							modeDisabled={!notebook || running || modeSaving}
							modeSaving={modeSaving}
							modeError={modeError}
							onToggleMode={() => void setTeachingMode(notebook?.teachingMode === "adhd" ? "standard" : "adhd")}
							onOpenSettings={() => setSettingsOpen(true)}
							onOpenSearch={() => setSearchOpen(true)}
						/>
						<div className="notebook-column">
							{notebook === null ? (
								<div className="notebook-loading">Loading…</div>
							) : isEmpty ? (
								<EmptyState
									courseName={workspace?.name ?? ""}
									sourceCount={sourceCount}
									onBrowseSources={browseSources}
									onStarter={(text) => {
										const el = composerRef.current;
										if (!el) return setDraft(text);
										el.focus();
										el.edit(text, text.length);
									}}
								>
									{composer}
								</EmptyState>
							) : (
								deck ? (
									<>
										<DeckView
											notebook={notebook}
											position={deckPosition}
											firstAssistantOfTurn={firstAssistantOfTurn}
											onNeedAgent={() => setSettingsOpen(true)}
											composer={composer}
										/>
									</>
								) : <>
									<div className="cells">
										{topLevel.map((cell, i) => {
											const turn = notebook.turns[cell.turnId];
											const threadCells = childrenOf.get(cell.id) ?? [];
											const threadPending = pendingTurn?.parentId === cell.id ? pendingTurn : undefined;
											const isFirstAssistant =
												cell.kind !== "prompt" &&
												firstAssistantOfTurn.get(cell.turnId) === cell.id;
											const thinking =
												turn?.status === "running" &&
												!streamingTurns.has(cell.turnId);
											return (
												<div key={cell.id}>
													<CellFrame cell={cell}>
														{isFirstAssistant && turn && <ActivityLine turn={turn} thinking={thinking} />}
														<CellContent
															cell={cell}
															number={i + 1}
															turnError={turn?.status === "error" ? turn.error : undefined}
														/>
													</CellFrame>
													{(threadCells.length > 0 || threadPending) && (
														<Thread
															root={cell}
															cells={threadCells}
															turns={notebook.turns}
															firstAssistantOfTurn={firstAssistantOfTurn}
															pendingTurn={threadPending}
														/>
													)}
													{pendingAfter === cell.id && (
														<div className="pending-cell">
															<ActivityLine turn={pendingTurn!} thinking />
														</div>
													)}
												</div>
											);
										})}
										{pendingAfter === "end" && (
											<div className="pending-cell">
												<ActivityLine turn={pendingTurn!} thinking />
											</div>
										)}
									</div>
									{composer}
								</>
							)}
						</div>
					</main>
					</WorkspacePanes>
					{settingsOpen && (
						<WorkspaceSettings
							onClose={() => setSettingsOpen(false)}
							onSaved={() => void refreshAgent()}
							showTitle={showTitle}
							onShowTitle={setShowTitle}
						/>
					)}
					{searchOpen && (
						<SearchPalette
							outline={outline}
							cellLabel={(cellId) => {
								const cell = byId.get(cellId);
								const index = cell && indexOfCell.get(rootIdOf(cell, byId));
								return index === undefined ? "" : `[${index}]`;
							}}
							contentRoot={notebookRef.current}
							onNavigate={navigateTo}
							onClose={() => setSearchOpen(false)}
						/>
					)}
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
					</CellRevisionContext.Provider>
				</NotebookActionsContext.Provider>
			</SourceOpenContext.Provider>
		</div>
	);
}
