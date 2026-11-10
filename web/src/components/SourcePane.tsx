/** Workspace file finder and rendered/source views; sizing belongs to WorkspacePanes. */
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { SourceMarkdown } from "../md/SourceMarkdown";
import { SourceHtml } from "./SourceHtml";
import { MentionText } from "./SourceMentions";
import { FileFinder, initialFinderState, revealInFinder, type FinderState } from "./FileFinder";
import { listSources, sourceRawUrl, type SourceList } from "../api";

export interface OpenSource {
	path: string;
	fragment?: string;
}

/** `source` null means browsing workspace files. */
export interface SourcePaneState {
	source: OpenSource | null;
}

function parseLineFragment(fragment?: string): { a: number; b: number } | null {
	const match = /(?:^|;)L(\d+)(?:-L?(\d+))?/.exec(fragment ?? "");
	if (!match) return null;
	return { a: Number(match[1]), b: Number(match[2] ?? match[1]) };
}

function ext(path: string): string {
	const i = path.lastIndexOf(".");
	return i === -1 ? "" : path.slice(i + 1).toLowerCase();
}

function FileView({ open }: { open: OpenSource }) {
	const kind = ext(open.path);
	const rawUrl = sourceRawUrl(open.path);
	const lines = useMemo(() => parseLineFragment(open.fragment), [open.fragment]);
	const [text, setText] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [mode, setMode] = useState<"preview" | "source">("preview");
	const highlightRef = useRef<HTMLDivElement>(null);
	const containerRef = useRef<HTMLDivElement>(null);

	const isImage = ["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif"].includes(kind);
	const isPdf = kind === "pdf";
	const isMd = kind === "md" || kind === "markdown";
	const isHtml = kind === "html" || kind === "htm";
	const renderable = isMd || isHtml;

	useEffect(() => {
		setText(null);
		setError(null);
		if (isImage || isPdf) return;
		let alive = true;
		fetch(rawUrl)
			.then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))))
			.then((body) => {
				if (alive) setText(body);
			})
			.catch((err: unknown) => {
				if (alive) setError(`Cannot load ${open.path}: ${err instanceof Error ? err.message : String(err)}`);
			});
		return () => {
			alive = false;
		};
	}, [rawUrl, isImage, isPdf]);

	// Line citations remain available when Source is explicitly selected.
	useEffect(() => {
		if (text === null || !lines) return;
		const container = containerRef.current;
		const target = highlightRef.current;
		if (container && target) {
			target.scrollIntoView({ block: "center" });
		}
	}, [text, lines, mode]);

	if (isPdf) {
		const page = /page=(\d+)/.exec(open.fragment ?? "")?.[1] ?? "1";
		return <iframe className="source-pdf" src={`${rawUrl}#page=${page}`} title={open.path} />;
	}
	if (isImage) {
		return <img className="source-image" src={rawUrl} alt={open.path} />;
	}
	if (error) return <p className="source-empty" role="alert">{error}</p>;
	if (text === null) return <p className="source-empty" role="status">Loading…</p>;
	const allLines = text.split("\n");
	return (
		<div className="source-document">
			{renderable && (
				<div className="source-view-controls" role="group" aria-label="File view">
					<button type="button" className="source-pane-tab" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>Preview</button>
					<button type="button" className="source-pane-tab" aria-pressed={mode === "source"} onClick={() => setMode("source")}>Source</button>
				</div>
			)}
			{renderable && mode === "preview" ? (
				isHtml ? <SourceHtml text={text} path={open.path} /> : <SourceMarkdown text={text} path={open.path} fragment={lines ? undefined : open.fragment} />
			) : (
		<div className="source-code" ref={containerRef}>
			{allLines.map((line, i) => {
				const n = i + 1;
				const highlighted = lines !== null && n >= lines.a && n <= lines.b;
				return (
					<div
						key={n}
						ref={highlighted && n === lines.a ? highlightRef : undefined}
						className={`code-line ${highlighted ? "code-line-hl" : ""}`}
					>
						<span className="code-ln">{n}</span>
						<span className="code-text">
							<MentionText>{line || " "}</MentionText>
						</span>
					</div>
				);
			})}
		</div>
			)}
		</div>
	);
}

export function SourcePane({
	state,
	onClose,
	onOpen,
}: {
	state: SourcePaneState;
	onClose: () => void;
	onOpen: (path: string) => void;
}) {
	const source = state.source;
	const [tab, setTab] = useState<"file" | "sources">(source ? "file" : "sources");
	const [finder, setFinder] = useState<FinderState>(() => (source ? revealInFinder(initialFinderState, source.path) : initialFinderState));
	const [list, setList] = useState<SourceList | null>(null);
	const [listError, setListError] = useState(false);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		setTab(state.source ? "file" : "sources");
		const path = state.source?.path;
		if (path) setFinder((f) => revealInFinder(f, path));
	}, [state]);

	useEffect(() => {
		let alive = true;
		setListError(false);
		listSources()
			.then((res) => {
				if (alive) setList(res);
			})
			.catch(() => {
				if (alive) setListError(true);
			});
		return () => {
			alive = false;
		};
	}, [attempt]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [state, onClose]);

	return (
		<section className="source-pane chrome" aria-label="Workspace files">
			<div className="source-pane-head">
				<div className="source-pane-tabs">
					<button
						type="button"
						className={`source-pane-tab ${tab === "sources" ? "source-pane-tab-active" : ""}`}
						onClick={() => setTab("sources")}
					>
						Workspace files
					</button>
					{source && (
						<button
							type="button"
							className={`source-pane-tab ${tab === "file" ? "source-pane-tab-active" : ""}`}
							onClick={() => setTab("file")}
						>
						Open file
					</button>
					)}
				</div>
				{tab === "file" && source && <code className="path-chip source-pane-path">{source.path}</code>}
				<button type="button" className="icon-btn" aria-label="Close file pane" title="Close (Esc)" onClick={onClose}>
					<X size={16} />
				</button>
			</div>
			<div className={`source-pane-body ${tab === "file" && source ? "" : "source-pane-body-finder"}`}>
				{tab === "file" && source ? (
					<FileView key={`${source.path}:${source.fragment ?? ""}`} open={source} />
				) : (
					<FileFinder
						list={list}
						error={listError}
						onRetry={() => setAttempt((n) => n + 1)}
						state={finder}
						onChange={setFinder}
						openPath={source?.path ?? null}
						onOpen={onOpen}
					/>
				)}
			</div>
		</section>
	);
}
