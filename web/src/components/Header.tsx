/** Sticky header over the notebook column: sidebar toggle (folds the docked
 * sidebar, or opens the drawer below 1024px; also ⌘/Super+B), the notebook
 * title (click to rename), a live "Teaching…" status while a turn runs, the
 * per-notebook ADHD mode switch, the search button that opens the ⌘K palette,
 * and the workspace agent settings entry (always reachable, even when the
 * notebook's agent is unavailable). */
import { useEffect, useRef, useState } from "react";
import { PanelLeft, Pencil, Search, Settings } from "lucide-react";
import type { TeachingMode } from "@shared/types";
import { sourceMentions } from "../source-mentions";
import { MentionText } from "./SourceMentions";

function TitleEditor({ title, onRename }: { title: string; onRename: (title: string) => void }) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(title);
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (editing) inputRef.current?.select();
	}, [editing]);

	const commit = () => {
		const next = draft.trim();
		if (next.length >= 1 && next.length <= 120 && next !== title) onRename(next);
		setEditing(false);
	};

	const begin = () => {
		setDraft(title);
		setEditing(true);
	};

	if (editing) {
		return (
			<input
				ref={inputRef}
				className="header-title-input"
				value={draft}
				maxLength={120}
				aria-label="Notebook title"
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") commit();
					if (e.key === "Escape") setEditing(false);
				}}
			/>
		);
	}
	// A title can quote the first prompt verbatim, so it may contain a completed
	// reference. Links must not live inside the rename button (nested interactive
	// elements), so such titles split into text + an explicit rename control.
	if (sourceMentions(title).length > 0) {
		return (
			<span className="header-title-row">
				<span
					className="header-title header-title-static"
					title="Rename notebook"
					onClick={(event) => {
						if (event.target === event.currentTarget) begin();
					}}
				>
					<MentionText>{title}</MentionText>
				</span>
				<button
					type="button"
					className="header-title-rename icon-btn"
					aria-label="Rename notebook"
					title="Rename notebook"
					onClick={begin}
				>
					<Pencil size={13} aria-hidden="true" />
				</button>
			</span>
		);
	}
	return (
		<button type="button" className="header-title" title="Rename notebook" onClick={begin}>
			{title}
		</button>
	);
}

export function Header({
	title,
	onRename,
	onToggleRail,
	running,
	teachingMode,
	modeDisabled,
	modeSaving,
	modeError,
	onToggleMode,
	onOpenSettings,
	onOpenSearch,
}: {
	title: string | null;
	onRename: (title: string) => void;
	onToggleRail: () => void;
	running: boolean;
	teachingMode: TeachingMode;
	modeDisabled: boolean;
	modeSaving: boolean;
	modeError: string | null;
	onToggleMode: () => void;
	onOpenSettings: () => void;
	onOpenSearch: () => void;
}) {
	const modeHelp = modeSaving
		? "Saving…"
		: running
			? "Can change once this reply finishes."
			: "Smaller steps, same depth. Applies to the next reply.";
	return (
		<header className="header chrome">
			<button type="button" className="icon-btn rail-burger" aria-label="Toggle sidebar" aria-controls="navigation-pane" title="Toggle sidebar (⌘B)" onClick={onToggleRail}>
				<PanelLeft size={17} />
			</button>
			<div className="header-main">
				{title !== null && <TitleEditor key={title} title={title} onRename={onRename} />}
				{running && (
					<span className="header-status" role="status">
						<span className="running-dot" /> Teaching…
					</span>
				)}
			</div>
			<button
				type="button"
				className="mode-switch"
				role="switch"
				aria-checked={teachingMode === "adhd"}
				aria-describedby="mode-switch-help"
				aria-busy={modeSaving}
				disabled={modeDisabled}
				title={modeHelp}
				onClick={onToggleMode}
			>
				<span>ADHD mode</span>
				<span className="mode-switch-track" aria-hidden="true">
					<span />
				</span>
				<span id="mode-switch-help" className="sr-only">
					{modeHelp}
				</span>
			</button>
			<button
				type="button"
				className="header-search"
				aria-label="Search notebook"
				aria-haspopup="dialog"
				aria-keyshortcuts="Meta+K"
				title="Search notebook (⌘K)"
				onClick={onOpenSearch}
			>
				<Search size={14} aria-hidden="true" />
				<span className="header-search-label">Search</span>
				<kbd className="header-search-kbd" aria-hidden="true">⌘K</kbd>
			</button>
			<button
				type="button"
				id="workspace-settings-trigger"
				className="icon-btn header-settings"
				aria-label="Workspace agent settings"
				aria-haspopup="dialog"
				title="Workspace agent settings"
				onClick={onOpenSettings}
			>
				<Settings size={16} />
			</button>
			{modeError && (
				<div className="header-error" role="alert">
					{modeError}
				</div>
			)}
		</header>
	);
}
