/** Right drawer (28rem): a source file view or a SOURCES tab. .md renders
 * through Markdown, images via <img>, .pdf via an iframe with #page=n,
 * other text line-numbered with #L<a>-L<b> highlighting. */
import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { Markdown } from "../md/Markdown";
import { listSources, sourceRawUrl, type SourceFile } from "../api";

export interface OpenSource {
	path: string;
	fragment?: string;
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
						<span className="source-size">{f.size} B</span>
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
	const highlightRef = useRef<HTMLDivElement>(null);
	const containerRef = useRef<HTMLDivElement>(null);

	const isImage = ["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif"].includes(kind);
	const isPdf = kind === "pdf";
	const isMd = kind === "md" || kind === "markdown";

	useEffect(() => {
		setText(null);
		if (isImage || isPdf) return;
		let alive = true;
		fetch(rawUrl)
			.then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))))
			.then((body) => {
				if (alive) setText(body);
			})
			.catch(() => {
				if (alive) setText("");
			});
		return () => {
			alive = false;
		};
	}, [rawUrl, isImage, isPdf]);

	// Scroll the drawer body to the first highlighted line.
	useEffect(() => {
		if (text === null || !lines) return;
		const container = containerRef.current;
		const target = highlightRef.current;
		if (container && target) {
			container.scrollTop = target.offsetTop - container.clientHeight / 3;
		}
	}, [text, lines]);

	if (isPdf) {
		const page = /page=(\d+)/.exec(open.fragment ?? "")?.[1] ?? "1";
		return <iframe className="source-pdf" src={`${rawUrl}#page=${page}`} title={open.path} />;
	}
	if (isImage) {
		return <img className="source-image" src={rawUrl} alt={open.path} />;
	}
	if (isMd && lines === null) {
		return (
			<div className="source-md prose-k">
				<Markdown>{text ?? ""}</Markdown>
			</div>
		);
	}
	const allLines = (text ?? "").split("\n");
	return (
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
	);
}

export function SourceDrawer({
	open,
	onClose,
	onOpen,
}: {
	open: OpenSource | null;
	onClose: () => void;
	onOpen: (path: string) => void;
}) {
	const [tab, setTab] = useState<"file" | "sources">("file");

	useEffect(() => {
		if (open) setTab("file");
	}, [open]);

	if (!open) return null;
	return (
		<div className="drawer chrome" role="dialog" aria-label="Source viewer">
			<div className="drawer-head">
				<div className="drawer-tabs">
					<button
						type="button"
						className={`drawer-tab ${tab === "file" ? "drawer-tab-active" : ""}`}
						onClick={() => setTab("file")}
					>
						File
					</button>
					<button
						type="button"
						className={`drawer-tab ${tab === "sources" ? "drawer-tab-active" : ""}`}
						onClick={() => setTab("sources")}
					>
						Sources
					</button>
				</div>
				<button type="button" className="theme-btn" aria-label="Close drawer" onClick={onClose}>
					<X size={17} />
				</button>
			</div>
			<div className="drawer-sub">
				<code className="path-chip">{open.path}</code>
			</div>
			<div className="drawer-body">
				{tab === "file" ? (
					<FileView key={`${open.path}:${open.fragment ?? ""}`} open={open} />
				) : (
					<SourcesTab onOpen={onOpen} />
				)}
			</div>
		</div>
	);
}
