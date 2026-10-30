/** Left rail: 16rem, drawer below 1024px. NOTEBOOKS list ordered by
 * updatedAt with + New and inline rename (double-click, PATCH title);
 * OUTLINE from extractOutline, indented by level, prompt items muted,
 * thread-count badges, IntersectionObserver-tracked active item. */
import { useEffect, useRef, useState } from "react";
import type { NotebookMeta } from "@shared/types";
import type { OutlineItem } from "@shared/outline";

export function LeftRail({
	notebooks,
	activeId,
	outline,
	activeAnchor,
	onNavigate,
	onNew,
	onRename,
	onClose,
	open,
}: {
	notebooks: NotebookMeta[];
	activeId: string | null;
	outline: OutlineItem[];
	activeAnchor: string | null;
	onNavigate: (item: OutlineItem) => void;
	onNew: () => void;
	onRename: (id: string, title: string) => void;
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
			<div className="section-label rail-label">Notebooks</div>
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
			<button type="button" className="rail-new" onClick={onNew}>
				+ New
			</button>

			<div className="section-label rail-label outline-label">Outline</div>
			<ul className="rail-list">
				{outline.map((item) => (
					<li key={`${item.cellId}-${item.anchor}`}>
						<button
							type="button"
							className={`outline-item kind-${item.kind} ${activeAnchor === item.anchor ? "outline-active" : ""}`}
							style={{ paddingLeft: `${(item.level - 1) * 0.75}rem` }}
							onClick={() => onNavigate(item)}
						>
							<span className="outline-text">{item.text}</span>
							{item.threadCount ? <span className="thread-badge">{item.threadCount}</span> : null}
						</button>
					</li>
				))}
			</ul>
		</aside>
	);
}
