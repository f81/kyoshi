/** Sidebar: course identity, a VS Code-style icon tab strip switching between
 * two views — Notebooks (New notebook, the list in updatedAt order,
 * double-click to rename) and Outline (the active notebook's contents,
 * IntersectionObserver-tracked active item, thread-count badges) — and a
 * footer with the course-files browser and the theme toggle. The chosen tab
 * persists locally. Becomes a drawer below 1024px. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { FolderOpen, GalleryHorizontal, Moon, NotebookText, Plus, Sun, TableOfContents, type LucideIcon } from "lucide-react";
import type { NotebookFormat, NotebookMeta } from "@shared/types";
import type { OutlineItem } from "@shared/outline";
import { sourceMentions } from "../source-mentions";
import { MentionText } from "./SourceMentions";

type RailTab = "notebooks" | "outline";
const RAIL_TABS: { id: RailTab; label: string; icon: LucideIcon }[] = [
	{ id: "notebooks", label: "Notebooks", icon: NotebookText },
	{ id: "outline", label: "Outline", icon: TableOfContents },
];
const TAB_KEY = "kyoshi.navigation-tab";

function savedTab(): RailTab {
	try { return localStorage.getItem(TAB_KEY) === "outline" ? "outline" : "notebooks"; } catch { return "notebooks"; }
}

function ThemeToggle() {
	const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
	const toggle = () => {
		const next = !dark;
		setDark(next);
		document.documentElement.classList.toggle("dark", next);
		localStorage.setItem("theme", next ? "dark" : "light");
	};
	return (
		<button type="button" className="icon-btn theme-btn" onClick={toggle} aria-label="Toggle theme" title="Toggle theme">
			{dark ? <Sun size={16} /> : <Moon size={16} />}
		</button>
	);
}

export function LeftRail({
	courseName,
	sourceCount,
	notebooks,
	activeId,
	outline,
	activeAnchor,
	onNavigate,
	onNew,
	onRename,
	onBrowseSources,
	onClose,
	open,
}: {
	courseName: string;
	sourceCount: number | null;
	notebooks: NotebookMeta[];
	activeId: string | null;
	outline: OutlineItem[];
	activeAnchor: string | null;
	onNavigate: (item: OutlineItem) => void;
	onNew: (format: NotebookFormat) => void;
	onRename: (id: string, title: string) => void;
	onBrowseSources: () => void;
	onClose?: () => void;
	open?: boolean;
}) {
	const [tab, setTab] = useState<RailTab>(savedTab);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const tabRefs = useRef(new Map<RailTab, HTMLButtonElement>());
	const idBase = useId();

	useEffect(() => {
		try { localStorage.setItem(TAB_KEY, tab); } catch { /* Storage may be disabled. */ }
	}, [tab]);

	// Roving focus across the tab strip (WAI-ARIA tabs, automatic activation).
	const onTabKey = (e: KeyboardEvent) => {
		const i = RAIL_TABS.findIndex((t) => t.id === tab);
		const next =
			e.key === "ArrowRight" ? RAIL_TABS[(i + 1) % RAIL_TABS.length]
			: e.key === "ArrowLeft" ? RAIL_TABS[(i - 1 + RAIL_TABS.length) % RAIL_TABS.length]
			: e.key === "Home" ? RAIL_TABS[0]
			: e.key === "End" ? RAIL_TABS[RAIL_TABS.length - 1]
			: null;
		if (!next) return;
		e.preventDefault();
		setTab(next.id);
		tabRefs.current.get(next.id)?.focus();
	};

	useEffect(() => {
		if (renaming) inputRef.current?.select();
	}, [renaming]);

	const commit = () => {
		if (renaming) {
			const title = draft.trim();
			if (title.length >= 1 && title.length <= 120 && title !== notebooks.find((n) => n.id === renaming)?.title) {
				onRename(renaming, title);
			}
		}
		setRenaming(null);
	};

	const sorted = [...notebooks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

	return (
		<aside className={`rail chrome ${open ? "rail-open" : ""}`}>
			<div className="rail-head">
				<div className="rail-brand">Kyoshi</div>
				<div className="rail-course" title={courseName}>
					{courseName || "\u00a0"}
				</div>
			</div>

			<div className="rail-tabs" role="tablist" aria-label="Sidebar views" onKeyDown={onTabKey}>
				{RAIL_TABS.map(({ id: tabId, label, icon: Icon }) => {
					const selected = tab === tabId;
					return (
						<button
							key={tabId}
							ref={(el) => {
								if (el) tabRefs.current.set(tabId, el);
								else tabRefs.current.delete(tabId);
							}}
							type="button"
							role="tab"
							id={`${idBase}-tab-${tabId}`}
							aria-selected={selected}
							aria-controls={`${idBase}-panel`}
							aria-label={label}
							title={label}
							tabIndex={selected ? 0 : -1}
							className="rail-tab"
							onClick={() => setTab(tabId)}
						>
							<Icon size={17} strokeWidth={1.75} />
						</button>
					);
				})}
			</div>

			<div
				className="rail-scroll"
				role="tabpanel"
				id={`${idBase}-panel`}
				aria-labelledby={`${idBase}-tab-${tab}`}
			>
				{tab === "notebooks" ? (
					<div className="rail-section">
						<div className="rail-label">Notebooks</div>
						<div className="rail-new-row">
							<button type="button" className="rail-new" onClick={() => onNew("notebook")}>
								<Plus size={15} /> New notebook
							</button>
							<button type="button" className="rail-new" title="One slide at a time, written as you go" onClick={() => onNew("deck")}>
								<GalleryHorizontal size={15} /> New deck
							</button>
						</div>
						<ul className="rail-list">
							{sorted.map((nb) => {
								const startRename = () => {
									setRenaming(nb.id);
									setDraft(nb.title);
								};
								return (
									<li key={nb.id}>
										{renaming === nb.id ? (
											<input
												ref={inputRef}
												className="rail-rename"
												value={draft}
												maxLength={120}
												onChange={(e) => setDraft(e.target.value)}
												onBlur={commit}
												onKeyDown={(e) => {
													if (e.key === "Enter") commit();
													if (e.key === "Escape") setRenaming(null);
												}}
											/>
										) : (
											<button
												type="button"
												className={`rail-item ${nb.id === activeId ? "rail-item-active" : ""}`}
												title="Double-click to rename"
												onClick={() => {
													location.hash = `#/nb/${nb.id}`;
													onClose?.();
												}}
												onDoubleClick={startRename}
											>
												{/* A title can quote the first prompt; references show as inert chips
												    so clicking anywhere on the row opens the notebook. */}
												{nb.format === "deck" && <GalleryHorizontal size={13} className="rail-item-deck" aria-label="Deck" />}
												<MentionText inert>{nb.title}</MentionText>
											</button>
										)}
									</li>
								);
							})}
						</ul>
					</div>
				) : (
					<div className="rail-section">
						<div className="rail-label">Outline</div>
						{outline.length === 0 ? (
							<p className="rail-empty">No headings or questions yet.</p>
						) : (
							<ul className="rail-list outline-list">
								{outline.map((item) => {
									// Outline labels are the first 60 chars of the cell, so a completed
									// reference can survive. Parse the raw label (stripping $ would
									// corrupt a path); references are inert chips inside the button.
									const hasMention = sourceMentions(item.text).length > 0;
									const indent = `${0.625 + (item.level - 1) * 0.75}rem`;
									const active = activeAnchor === item.anchor;
									return (
										<li key={`${item.cellId}-${item.anchor}`}>
											<button
												type="button"
												className={`outline-item kind-${item.kind} ${active ? "outline-active" : ""}`}
												style={{ paddingLeft: indent }}
												onClick={() => onNavigate(item)}
											>
												<span className="outline-text">
													{hasMention ? <MentionText inert>{item.text}</MentionText> : item.text.replace(/\$/g, "")}
												</span>
												{item.threadCount ? (
													<span className="thread-badge" title={`${item.threadCount} in thread`}>
														{item.threadCount}
													</span>
												) : null}
											</button>
										</li>
									);
								})}
							</ul>
						)}
					</div>
				)}
			</div>

			<div className="rail-foot">
				<button type="button" className="rail-sources" onClick={onBrowseSources}>
					<FolderOpen size={15} />
					<span>Workspace files</span>
					{sourceCount !== null && <span className="rail-count">{sourceCount}</span>}
				</button>
				<ThemeToggle />
			</div>
		</aside>
	);
}
