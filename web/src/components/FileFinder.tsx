/** Finder-style list view of workspace files: folders expand in place, breadcrumbs navigate, search spans the workspace. */
import { useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowUp, ChevronDown, ChevronRight, ChevronUp, File, FileCode, FileImage, FileText, Folder, FolderOpen, Search, X } from "lucide-react";
import type { SourceList } from "../api";
import { ancestorsOf, buildTree, findDir, parentOf, searchRows, visibleRows, type Sort, type SortKey, type TreeNode, type TreeRow } from "../file-tree";
import "./FileFinder.css";

export interface FinderState {
	/** Folder shown as the list root; "" is the workspace. */
	dir: string;
	expanded: ReadonlySet<string>;
	query: string;
	sort: Sort;
	/** Keyboard/selection row, by path. */
	active: string | null;
}

export const initialFinderState: FinderState = { dir: "", expanded: new Set(), query: "", sort: { key: "name", desc: false }, active: null };

/** Expand to and select `path`, leaving the current folder if it doesn't contain the file. */
export function revealInFinder(state: FinderState, path: string): FinderState {
	const expanded = new Set(state.expanded);
	for (const dir of ancestorsOf(path)) expanded.add(dir);
	const dir = !state.dir || path.startsWith(`${state.dir}/`) ? state.dir : "";
	return { ...state, dir, expanded, active: path };
}

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "bmp", "heic"]);
const TEXT = new Set(["md", "markdown", "txt", "pdf", "rtf", "doc", "docx", "odt", "tex", "csv"]);
const CODE = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "html", "htm", "css", "py", "ipynb", "rs", "go", "java", "c", "cc", "cpp", "h", "hpp", "sh", "rb", "php", "swift", "kt", "sql", "yml", "yaml", "toml", "xml", "r", "m", "jl", "hs", "ml", "lua"]);

function FileIcon({ node, open }: { node: TreeNode; open: boolean }) {
	if (node.kind === "dir") return open ? <FolderOpen size={15} /> : <Folder size={15} />;
	const dot = node.name.lastIndexOf(".");
	const ext = dot <= 0 ? "" : node.name.slice(dot + 1).toLowerCase();
	if (IMAGE.has(ext)) return <FileImage size={15} />;
	if (CODE.has(ext)) return <FileCode size={15} />;
	if (TEXT.has(ext)) return <FileText size={15} />;
	return <File size={15} />;
}

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function formatModified(ms: number): string {
	if (!ms) return "—";
	const date = new Date(ms);
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const dayMs = 24 * 60 * 60 * 1000;
	if (ms >= today.getTime()) return `Today, ${timeFormat.format(date)}`;
	if (ms >= today.getTime() - dayMs) return `Yesterday, ${timeFormat.format(date)}`;
	return dayFormat.format(date);
}

function plural(n: number, word: string): string {
	return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

const COLUMNS: { key: SortKey; label: string }[] = [
	{ key: "name", label: "Name" },
	{ key: "modified", label: "Modified" },
	{ key: "size", label: "Size" },
];

export function FileFinder({
	list,
	error,
	onRetry,
	state,
	onChange,
	openPath,
	onOpen,
}: {
	list: SourceList | null;
	error: boolean;
	onRetry: () => void;
	state: FinderState;
	onChange: (update: (state: FinderState) => FinderState) => void;
	/** File currently shown in the Open file tab. */
	openPath: string | null;
	onOpen: (path: string) => void;
}) {
	const tree = useMemo(() => (list ? buildTree(list.files) : null), [list]);
	const dir = tree ? findDir(tree, state.dir) ?? tree : null;
	const searching = state.query.trim() !== "";
	const rows = useMemo<TreeRow[]>(() => {
		if (!list || !dir) return [];
		return searching ? searchRows(list.files, state.query) : visibleRows(dir, state.expanded, state.sort);
	}, [list, dir, searching, state.query, state.expanded, state.sort]);
	const activePath = rows.some((row) => row.node.path === state.active) ? state.active : rows[0]?.node.path ?? null;

	const rowRefs = useRef(new Map<string, HTMLDivElement>());
	const pendingFocus = useRef<string | null>(null);
	const crumbsRef = useRef<HTMLOListElement>(null);
	const revealed = useRef(false);

	useEffect(() => {
		const path = pendingFocus.current;
		if (path === null) return;
		pendingFocus.current = null;
		rowRefs.current.get(path)?.focus();
	});

	// Returning from the Open file tab lands on the selection, not the top of a long folder.
	useEffect(() => {
		if (revealed.current || !activePath) return;
		revealed.current = true;
		rowRefs.current.get(activePath)?.scrollIntoView({ block: "center" });
	}, [activePath]);

	useEffect(() => {
		const crumbs = crumbsRef.current;
		if (crumbs) crumbs.scrollLeft = crumbs.scrollWidth;
	}, [state.dir]);

	const focusRow = (path: string) => {
		pendingFocus.current = path;
		onChange((s) => ({ ...s, active: path }));
	};
	const setExpanded = (path: string, open: boolean) => onChange((s) => {
		const expanded = new Set(s.expanded);
		if (open) expanded.add(path);
		else expanded.delete(path);
		return { ...s, expanded, active: path };
	});
	const enterDir = (path: string) => onChange((s) => ({ ...s, dir: path, query: "", active: null }));
	const goUp = () => {
		if (!state.dir) return;
		pendingFocus.current = state.dir;
		onChange((s) => ({ ...s, dir: parentOf(s.dir), query: "", active: s.dir }));
	};
	const sortBy = (key: SortKey) => onChange((s) => ({ ...s, sort: { key, desc: s.sort.key === key ? !s.sort.desc : key !== "name" } }));

	const onRowClick = (event: MouseEvent, node: TreeNode) => {
		if (node.kind === "file") {
			onChange((s) => ({ ...s, active: node.path }));
			onOpen(node.path);
			return;
		}
		// The first click of a double-click toggled; the second restores it and opens the folder.
		setExpanded(node.path, !state.expanded.has(node.path));
		if (event.detail === 2) enterDir(node.path);
	};

	const onTreeKey = (event: KeyboardEvent) => {
		const index = rows.findIndex((row) => row.node.path === activePath);
		const row = rows[index];
		if (!row) return;
		const node = row.node;
		const mod = event.metaKey || event.ctrlKey;
		let handled = true;
		if (event.key === "ArrowDown" && mod) {
			if (node.kind === "dir") enterDir(node.path);
			else onOpen(node.path);
		} else if (event.key === "ArrowUp" && mod) goUp();
		else if (event.key === "ArrowDown") focusRow(rows[Math.min(index + 1, rows.length - 1)]!.node.path);
		else if (event.key === "ArrowUp") focusRow(rows[Math.max(index - 1, 0)]!.node.path);
		else if (event.key === "Home") focusRow(rows[0]!.node.path);
		else if (event.key === "End") focusRow(rows[rows.length - 1]!.node.path);
		else if (event.key === "ArrowRight" && node.kind === "dir") {
			if (!state.expanded.has(node.path)) setExpanded(node.path, true);
			else if (rows[index + 1]?.depth === row.depth + 1) focusRow(rows[index + 1]!.node.path);
		} else if (event.key === "ArrowLeft") {
			if (node.kind === "dir" && state.expanded.has(node.path)) setExpanded(node.path, false);
			else if (row.depth > 0) focusRow(parentOf(node.path));
		} else if (event.key === "Enter" || event.key === " ") {
			if (node.kind === "dir") setExpanded(node.path, !state.expanded.has(node.path));
			else onOpen(node.path);
		} else handled = false;
		if (handled) event.preventDefault();
	};

	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Escape" && state.query) {
			event.stopPropagation();
			onChange((s) => ({ ...s, query: "" }));
		} else if (event.key === "ArrowDown" && rows[0]) {
			event.preventDefault();
			focusRow(rows[0].node.path);
		} else if (event.key === "Enter" && searching && rows[0]) {
			onOpen(rows[0].node.path);
		}
	};

	const crumbs = state.dir ? state.dir.split("/") : [];
	const status = !list ? null
		: searching ? `${plural(rows.length, "match")} in ${plural(list.files.length, "file")}`
		: `${plural(dir?.children.length ?? 0, "item")}${list.truncated ? " · Listing limited to the first 5,000 files" : ""}`;

	return (
		<div className="finder">
			<div className="finder-bar">
				<button type="button" className="icon-btn finder-up" aria-label="Enclosing folder" title="Enclosing folder (⌘↑)" disabled={!state.dir} onClick={goUp}>
					<ArrowUp size={15} />
				</button>
				<nav className="finder-crumbs-nav" aria-label="Folder path">
					<ol className="finder-crumbs" ref={crumbsRef}>
						<li>
							<button type="button" className="finder-crumb" aria-current={!state.dir && !searching ? "location" : undefined} onClick={() => enterDir("")}>Workspace</button>
						</li>
						{crumbs.map((name, i) => {
							const path = crumbs.slice(0, i + 1).join("/");
							return (
								<li key={path}>
									<ChevronRight size={12} aria-hidden="true" className="finder-crumb-sep" />
									<button type="button" className="finder-crumb" aria-current={i === crumbs.length - 1 && !searching ? "location" : undefined} onClick={() => enterDir(path)}>{name}</button>
								</li>
							);
						})}
					</ol>
				</nav>
				<label className="finder-search">
					<Search size={13} aria-hidden="true" />
					<input
						type="search"
						placeholder="Search workspace"
						aria-label="Search workspace files"
						value={state.query}
						onChange={(event) => {
							const query = event.target.value;
							onChange((s) => ({ ...s, query, active: null }));
						}}
						onKeyDown={onSearchKey}
					/>
					{state.query && (
						<button type="button" className="finder-search-clear" aria-label="Clear search" onClick={() => onChange((s) => ({ ...s, query: "" }))}>
							<X size={12} />
						</button>
					)}
				</label>
			</div>
			<div className="finder-scroll">
				<div className="finder-head" aria-hidden={searching || undefined}>
					{COLUMNS.map(({ key, label }) => {
						const sorted = !searching && state.sort.key === key;
						const Arrow = state.sort.desc ? ChevronDown : ChevronUp;
						return (
							<button
								key={key}
								type="button"
								className={`finder-col finder-col-${key}`}
								aria-pressed={sorted}
								disabled={searching}
								title={searching ? "Search results are ordered by best match" : `Sort by ${label.toLowerCase()}`}
								onClick={() => sortBy(key)}
							>
								<span>{label}</span>
								{sorted && <Arrow size={12} aria-hidden="true" />}
							</button>
						);
					})}
				</div>
				<div className="finder-rows" role="tree" aria-label={searching ? "Search results" : "Workspace files"} aria-busy={!list && !error} onKeyDown={onTreeKey}>
					{rows.map(({ node, depth }) => {
						const isDir = node.kind === "dir";
						const open = isDir && !searching && state.expanded.has(node.path);
						const folder = searching ? parentOf(node.path) : "";
						return (
							<div
								key={node.path}
								ref={(el) => {
									if (el) rowRefs.current.set(node.path, el);
									else rowRefs.current.delete(node.path);
								}}
								role="treeitem"
								aria-level={depth + 1}
								aria-expanded={isDir ? open : undefined}
								aria-selected={node.path === activePath}
								aria-current={node.path === openPath ? "page" : undefined}
								tabIndex={node.path === activePath ? 0 : -1}
								title={isDir ? "Double-click to open folder" : node.path}
								className="finder-row"
								style={{ "--depth": depth } as CSSProperties}
								onClick={(event) => onRowClick(event, node)}
								onFocus={() => {
									if (state.active !== node.path) onChange((s) => ({ ...s, active: node.path }));
								}}
							>
								<span className="finder-name">
									<span className="finder-twisty" aria-hidden="true">{isDir && <ChevronRight size={13} />}</span>
									<span className="finder-icon" aria-hidden="true"><FileIcon node={node} open={open} /></span>
									<span className="finder-label">{node.name}</span>
									{folder && <span className="finder-folder">{folder}</span>}
								</span>
								<span className="finder-modified">{formatModified(node.modified)}</span>
								<span className="finder-size">{isDir ? plural(node.children.length, "item") : formatSize(node.size)}</span>
							</div>
						);
					})}
				</div>
				{error ? (
					<p className="finder-empty" role="alert">Couldn’t load workspace files. <button type="button" onClick={onRetry}>Retry</button></p>
				) : !list ? (
					<p className="finder-empty" role="status">Loading…</p>
				) : !rows.length ? (
					<p className="finder-empty" role="status">{searching ? "No matching files." : list.files.length ? "This folder is empty." : "No files in this workspace."}</p>
				) : null}
			</div>

			{status && <div className="finder-status" role="status">{status}</div>}
		</div>
	);
}
