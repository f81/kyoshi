/** Sticky header over the notebook column: sidebar toggle (below 1024px),
 * the notebook title (click to rename), a live "Teaching…" status while a
 * turn runs, and the per-notebook ADHD mode switch. */
import { useEffect, useRef, useState } from "react";
import { Menu } from "lucide-react";
import type { TeachingMode } from "@shared/types";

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
	return (
		<button
			type="button"
			className="header-title"
			title="Rename notebook"
			onClick={() => {
				setDraft(title);
				setEditing(true);
			}}
		>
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
}) {
	const modeHelp = modeSaving
		? "Saving…"
		: running
			? "Can change once this reply finishes."
			: "Smaller steps, same depth. Applies to the next reply.";
	return (
		<header className="header chrome">
			<button type="button" className="icon-btn rail-burger" aria-label="Toggle sidebar" onClick={onToggleRail}>
				<Menu size={17} />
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
			{modeError && (
				<div className="header-error" role="alert">
					{modeError}
				</div>
			)}
		</header>
	);
}
