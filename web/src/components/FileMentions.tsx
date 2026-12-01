import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { FileText, Folder, SquareSlash } from "lucide-react";
import type { AgentCommand } from "@shared/types";
import { listSources, type SourceList } from "../api";
import { fileMentionAt, insertFileMention, insertSlashCommand, matchingCommands, matchingFiles, mentionTargets, slashCommandAt } from "../file-mentions";
import type { MentionInputHandle } from "./MentionInput";
import "./FileMentions.css";

/** The composer's completion menu: `@` picks a workspace file or folder anywhere; `/` at the start of the
 * draft picks one of the agent's advertised `commands` (pass none to disable it). */
export function useFileMentions(text: string, inputRef: RefObject<MentionInputHandle | null>, commands: AgentCommand[]) {
	const id = useId();
	const listRef = useRef<HTMLDivElement>(null);
	const [selection, setSelection] = useState({ start: 0, end: 0 });
	const [focused, setFocused] = useState(false);
	const [dismissed, setDismissed] = useState<string | null>(null);
	const [sources, setSources] = useState<SourceList | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [active, setActive] = useState(0);
	const slash = commands.length > 0 ? slashCommandAt(text, selection.start, selection.end) : null;
	const mention = slash ?? fileMentionAt(text, selection.start, selection.end);
	const commandQuery = slash?.query ?? null;
	const commandMatches = useMemo(
		() => (commandQuery === null ? [] : matchingCommands(commands, commandQuery)),
		[commands, commandQuery],
	);
	const context = JSON.stringify([text, selection.start, selection.end]);
	// A leading / that names no command is ordinary text (a path, say), so no empty command menu.
	const open = focused && mention !== null && dismissed !== context && (slash === null || commandMatches.length > 0);
	const filesOpen = open && slash === null;
	const query = mention?.query ?? "";
	const targets = useMemo(() => mentionTargets(sources?.files ?? []), [sources]);
	const matches = useMemo(() => (filesOpen ? matchingFiles(targets, query) : []), [filesOpen, targets, query]);
	const visible = matches.slice(0, 50);
	const count = slash ? commandMatches.length : visible.length;
	const selected = Math.min(active, Math.max(0, count - 1));
	const canChoose = slash ? count > 0 : !loading && !error && count > 0;

	useEffect(() => { setDismissed(null); }, [text, selection.start, selection.end]);

	useEffect(() => {
		if (!filesOpen) return;
		let alive = true;
		setLoading(true);
		setError(false);
		listSources().then((result) => {
			if (alive) setSources(result);
		}).catch(() => {
			if (alive) setError(true);
		}).finally(() => {
			if (alive) setLoading(false);
		});
		return () => { alive = false; };
	}, [filesOpen, attempt]);

	useLayoutEffect(() => { setActive(0); }, [query, open]);
	useLayoutEffect(() => {
		const list = listRef.current;
		const option = list?.children[selected] as HTMLElement | undefined;
		if (!list || !option) return;
		// Scroll only the results, never the surrounding notebook.
		if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
		else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
			list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
		}
	}, [selected, open, sources, loading, query]);

	const syncSelection = (start: number, end: number) => {
		setSelection((old) => old.start === start && old.end === end ? old : { start, end });
	};
	const choose = (index: number) => {
		const input = inputRef.current;
		if (!mention || !input) return;
		const next = slash
			? insertSlashCommand(text, slash, commandMatches[index]!.name)
			: insertFileMention(text, mention, visible[index]!.folder ? `${visible[index]!.path}/` : visible[index]!.path);
		setDismissed(context);
		input.focus({ preventScroll: true });
		input.edit(next.text, next.caret);
	};
	const onKeyDown = (event: KeyboardEvent<HTMLElement>): boolean => {
		if (!open || event.nativeEvent.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			setDismissed(context);
			return true;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			if (canChoose) setActive((selected + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
			return true;
		}
		// Enter on a fully typed command sends it; Tab still completes.
		if (event.key === "Enter" && slash && commandMatches[selected]?.name === slash.query) return false;
		if (event.key === "Enter" || (event.key === "Tab" && canChoose)) {
			event.preventDefault();
			if (canChoose) choose(selected);
			return true;
		}
		return false;
	};

	return {
		onKeyDown,
		inputProps: {
			role: "combobox",
			"aria-haspopup": "listbox" as const,
			"aria-label": "Message",
			"aria-autocomplete": "list" as const,
			"aria-controls": open ? id : undefined,
			"aria-expanded": open,
			"aria-activedescendant": open && canChoose ? `${id}-${selected}` : undefined,
			onSelectionChange: syncSelection,
			onFocus: () => setFocused(true),
			onBlur: () => setFocused(false),
		},
		menu: open && (slash ? (
			<div className="file-mentions" onMouseDown={(event) => event.preventDefault()}>
				<div className="file-mentions-heading"><span>Agent commands</span><span>↑↓ choose · Enter / Tab insert · Esc close</span></div>
				<div id={id} role="listbox" aria-label="Agent commands" className="file-mentions-list" ref={listRef}>
					{commandMatches.map((command, index) => (
						<div key={command.name} id={`${id}-${index}`} role="option" aria-selected={index === selected}
							className="file-mention-option" title={command.description} onMouseEnter={() => setActive(index)} onClick={() => choose(index)}>
							<SquareSlash size={16} aria-hidden="true" />
							<span className="file-mention-label"><span className="file-mention-name">/{command.name}
								{command.hint && <span className="slash-command-hint"> {command.hint}</span>}</span>
								{command.description && <span className="file-mention-directory">{command.description}</span>}
							</span>
						</div>
					))}
				</div>
				<div className="file-mentions-status" role="status">{commandMatches.length} {commandMatches.length === 1 ? "command" : "commands"} · Sent to the agent as typed</div>
			</div>
		) : (
			<div className="file-mentions" onMouseDown={(event) => event.preventDefault()}>
				<div className="file-mentions-heading"><span>Workspace files and folders</span><span>↑↓ choose · Enter / Tab insert · Esc close</span></div>
				<div id={id} role="listbox" aria-label="Workspace files and folders" aria-busy={loading} className="file-mentions-list" ref={listRef}>
					{canChoose && visible.map((target, index) => {
						const cut = target.path.lastIndexOf("/");
						return (
							<div key={target.path} id={`${id}-${index}`} role="option" aria-selected={index === selected}
								className="file-mention-option" title={target.folder ? `${target.path}/` : target.path} onMouseEnter={() => setActive(index)} onClick={() => choose(index)}>
								{target.folder ? <Folder size={16} aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
								<span className="file-mention-label"><span className="file-mention-name">{target.path.slice(cut + 1)}{target.folder ? "/" : ""}</span>
									{cut !== -1 && <span className="file-mention-directory">{target.path.slice(0, cut + 1)}</span>}
								</span>
							</div>
						);
					})}
				</div>
				{loading ? <div className="file-mentions-status" role="status">Loading workspace files…</div>
					: error ? <div className="file-mentions-status" role="alert">Couldn’t load workspace files. <button type="button" onClick={() => setAttempt((n) => n + 1)}>Retry</button></div>
					: !matches.length ? <div className="file-mentions-status" role="status">{sources?.files.length ? "No matching files or folders." : "No workspace files found."}</div>
					: <div className="file-mentions-status" role="status">{matches.length > visible.length ? `Showing ${visible.length} of ${matches.length} matches. Keep typing to narrow the list.` : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`} · References files and folders in this workspace{sources?.truncated ? " · File list limited to the first 5,000 files" : ""}</div>}
			</div>
		)),
	};
}
