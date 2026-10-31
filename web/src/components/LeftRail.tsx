/** Sidebar: course identity, New notebook, the notebook list (updatedAt
 * order, double-click to rename), the active notebook's contents outline
 * (IntersectionObserver-tracked active item, thread-count badges), and a
 * footer with the course-files browser and the theme toggle. Becomes a
 * drawer below 1024px. */
import { useEffect, useRef, useState } from "react";
import { FolderOpen, Moon, Plus, Sun } from "lucide-react";
import type { NotebookMeta } from "@shared/types";
import type { OutlineItem } from "@shared/outline";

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
	onNew: () => void;
	onRename: (id: string, title: string) => void;
	onBrowseSources: () => void;
	onClose?: () => void;
	open?: boolean;
}) {
	const [renaming, setRenaming] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);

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

			<button type="button" className="rail-new" onClick={onNew}>
				<Plus size={15} /> New notebook
			</button>

			<div className="rail-scroll">
				<div className="rail-section">
					<div className="rail-label">Notebooks</div>
					<ul className="rail-list">
						{sorted.map((nb) => (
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
										onDoubleClick={() => {
											setRenaming(nb.id);
											setDraft(nb.title);
										}}
									>
										{nb.title}
									</button>
								)}
							</li>
						))}
					</ul>
				</div>

				{outline.length > 0 && (
					<div className="rail-section">
						<div className="rail-label">Contents</div>
						<ul className="rail-list outline-list">
							{outline.map((item) => (
								<li key={`${item.cellId}-${item.anchor}`}>
									<button
										type="button"
										className={`outline-item kind-${item.kind} ${activeAnchor === item.anchor ? "outline-active" : ""}`}
										style={{ paddingLeft: `${0.625 + (item.level - 1) * 0.75}rem` }}
										onClick={() => onNavigate(item)}
									>
										<span className="outline-text">{item.text.replace(/\$/g, "")}</span>
										{item.threadCount ? (
											<span className="thread-badge" title={`${item.threadCount} in thread`}>
												{item.threadCount}
											</span>
										) : null}
									</button>
								</li>
							))}
						</ul>
					</div>
				)}
			</div>

			<div className="rail-foot">
				<button type="button" className="rail-sources" onClick={onBrowseSources}>
					<FolderOpen size={15} />
					<span>Course files</span>
					{sourceCount !== null && <span className="rail-count">{sourceCount}</span>}
				</button>
				<ThemeToggle />
			</div>
		</aside>
	);
}
