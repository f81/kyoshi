/** File browser and rendered/source views; sizing belongs to WorkspacePanes. */
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { SourceMarkdown } from "../md/SourceMarkdown";
import { SourceHtml } from "./SourceHtml";
import { listSources, sourceRawUrl, type SourceFile } from "../api";

export interface OpenSource {
	path: string;
	fragment?: string;
}

/** `source` null means browsing the file list. */
export interface SourcePaneState {
	source: OpenSource | null;
}

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

function SourcesTab({ onOpen }: { onOpen: (path: string) => void }) {
	const [files, setFiles] = useState<SourceFile[] | null>(null);
	useEffect(() => {
		let alive = true;
		listSources()
			.then((res) => {
				if (alive) setFiles(res.files);
			})
			.catch(() => {
				if (alive) setFiles([]);
			});
		return () => {
			alive = false;
		};
	}, []);
	return (
		<ul className="source-list">
			{(files ?? []).map((f) => (
				<li key={f.path}>
					<button type="button" className="source-item" onClick={() => onOpen(f.path)}>
						<span className="source-path">{f.path}</span>
						<span className="source-size">{formatSize(f.size)}</span>
					</button>
				</li>
			))}
			{files === null && <li className="source-empty">Loading…</li>}
			{files !== null && files.length === 0 && <li className="source-empty">No source files.</li>}
		</ul>
	);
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
						<span className="code-text">{line || " "}</span>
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

	useEffect(() => {
		setTab(state.source ? "file" : "sources");
	}, [state]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [state, onClose]);

	return (
		<section className="source-pane chrome" aria-label="Course files">
			<div className="source-pane-head">
				<div className="source-pane-tabs">
					<button
						type="button"
						className={`source-pane-tab ${tab === "sources" ? "source-pane-tab-active" : ""}`}
						onClick={() => setTab("sources")}
					>
						Course files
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
				<button type="button" className="icon-btn" aria-label="Close file pane" title="Close (Esc)" onClick={onClose}>
					<X size={16} />
				</button>
			</div>
			{tab === "file" && source && (
				<div className="source-pane-sub">
					<code className="path-chip">{source.path}</code>
				</div>
			)}
			<div className="source-pane-body">
				{tab === "file" && source ? (
					<FileView key={`${source.path}:${source.fragment ?? ""}`} open={source} />
				) : (
					<SourcesTab onOpen={onOpen} />
				)}
			</div>
		</section>
	);
}
