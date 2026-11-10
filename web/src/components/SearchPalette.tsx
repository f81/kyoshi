/** ⌘K notebook switcher: fuzzy-jumps to outline headings first, then to any
 * word in the rendered cells (highlighted in place via the CSS Highlight API).
 * A query starting with @ searches workspace files instead; Enter previews one. */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileText, Hash, Text } from "lucide-react";
import { listSources, type SourceList } from "../api";
import { matchingFiles } from "../file-mentions";
import type { OutlineItem } from "@shared/outline";
import { searchNotebook, wordsOf, type SearchPassage } from "../search";
import { sourceMentions } from "../source-mentions";
import { MentionPreviews } from "./SourceMentions";
import { SourceOpenContext, useSourceOpen } from "../source-context";
import "./SearchPalette.css";

/** One rendered cell's searchable text, with the DOM text nodes it came from. */
interface DomPassage extends SearchPassage {
	cellId: string;
	segments: { node: Text; start: number }[];
}

const BLOCK_TAGS: Record<string, true> = {
	P: true, LI: true, H1: true, H2: true, H3: true, H4: true, H5: true, H6: true, PRE: true, TD: true, TH: true,
	BLOCKQUOTE: true, DT: true, DD: true, FIGCAPTION: true, DIV: true, SECTION: true, TR: true, BR: true,
};
const SKIP = ".cell-number, .cell-toolbar, .activity-line, button, textarea, input, svg, script, style, .katex-mathml";
const HIGHLIGHT = "kyoshi-search";
const LIMIT = 50;

/** Reads every cell section under `root`; outline heading elements are left to the heading tier. */
function collectPassages(root: HTMLElement, headingAnchors: Set<string>): DomPassage[] {
	const passages: DomPassage[] = [];
	for (const section of root.querySelectorAll<HTMLElement>("section[id^='cell-']")) {
		const cellId = section.id.slice("cell-".length);
		const segments: DomPassage["segments"] = [];
		let text = "";
		let lastBlock: Element | null = null;
		const walker = document.createTreeWalker(section, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
			acceptNode(node) {
				if (node instanceof Element) {
					// Nested thread sections are passages of their own.
					if (node !== section && (node.matches(SKIP) || node.matches("section[id^='cell-']") || headingAnchors.has(node.id))) return NodeFilter.FILTER_REJECT;
					return NodeFilter.FILTER_SKIP;
				}
				return NodeFilter.FILTER_ACCEPT;
			},
		});
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const value = node.nodeValue ?? "";
			if (!value.trim()) continue;
			let block = node.parentElement;
			while (block && block !== section && !BLOCK_TAGS[block.tagName]) block = block.parentElement;
			if (text && block !== lastBlock) text += "\n";
			lastBlock = block;
			segments.push({ node: node as Text, start: text.length });
			text += value;
		}
		if (text) passages.push({ cellId, text, words: wordsOf(text), segments });
	}
	return passages;
}

/** DOM range for [start, end) of a passage, or null once its nodes were re-rendered. */
function rangeOf(passage: DomPassage, start: number, end: number): Range | null {
	const locate = (offset: number) => {
		let i = passage.segments.length - 1;
		while (i > 0 && passage.segments[i]!.start > offset) i--;
		const segment = passage.segments[i]!;
		return { node: segment.node, offset: Math.min(offset - segment.start, segment.node.length) };
	};
	const a = locate(start);
	const b = locate(end - 1);
	if (!a.node.isConnected || !b.node.isConnected) return null;
	const range = document.createRange();
	range.setStart(a.node, a.offset);
	range.setEnd(b.node, b.offset + 1);
	return range;
}

function Marked({ text, positions, offset = 0 }: { text: string; positions: number[]; offset?: number }) {
	const marked = new Set(positions.map((p) => p - offset));
	const parts: { text: string; hit: boolean }[] = [];
	for (let i = 0; i < text.length; i++) {
		const hit = marked.has(i);
		const last = parts[parts.length - 1];
		if (last && last.hit === hit) last.text += text[i];
		else parts.push({ text: text[i]!, hit });
	}
	return <>{parts.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : part.text))}</>;
}

export function SearchPalette({
	outline,
	cellLabel,
	contentRoot,
	onNavigate,
	onClose,
}: {
	outline: OutlineItem[];
	/** Gutter label of the top-level cell a cell belongs to, e.g. "[3]". */
	cellLabel: (cellId: string) => string;
	contentRoot: HTMLElement | null;
	onNavigate: (anchor: string) => void;
	onClose: () => void;
}) {
	const id = useId();
	const openSource = useSourceOpen();
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const headings = useMemo(() => outline.filter((item) => item.kind === "heading"), [outline]);
	// Snapshot of the rendered notebook when the palette opens.
	const passages = useMemo(
		() => (contentRoot ? collectPassages(contentRoot, new Set(headings.map((h) => h.anchor))) : []),
		[contentRoot, headings],
	);
	// "@…" mentions one course file: the rest of the query searches file paths.
	const fileQuery = /^\s*@/.test(query) ? query.trimStart().slice(1) : null;
	const results = useMemo(
		() => fileQuery === null ? searchNotebook(query, headings, passages, LIMIT) : [],
		[fileQuery, query, headings, passages],
	);
	const fileMode = fileQuery !== null;
	const [sources, setSources] = useState<SourceList | null>(null);
	const [sourcesError, setSourcesError] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const files = useMemo(
		() => fileQuery === null || !sources ? [] : matchingFiles(sources.files, fileQuery),
		[sources, fileQuery],
	);
	const browsing = !fileMode && !query.trim();
	const count = fileMode ? Math.min(files.length, LIMIT) : browsing ? headings.length : results.length;
	const selected = Math.min(active, Math.max(0, count - 1));

	useEffect(() => {
		if (!fileMode || sources) return;
		let alive = true;
		setSourcesError(false);
		listSources().then((list) => { if (alive) setSources(list); }).catch(() => { if (alive) setSourcesError(true); });
		return () => { alive = false; };
	}, [fileMode, sources, attempt]);

	useEffect(() => { inputRef.current?.focus(); }, []);
	useLayoutEffect(() => { setActive(0); }, [query]);
	useLayoutEffect(() => {
		listRef.current?.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: "nearest" });
	}, [selected, query]);

	const jumpToText = (passage: DomPassage, start: number, end: number) => {
		const range = rangeOf(passage, start, end);
		if (!range) {
			onNavigate(`cell-${passage.cellId}`);
			return;
		}
		range.startContainer.parentElement?.scrollIntoView({ behavior: "smooth", block: "center" });
		if (typeof Highlight === "undefined" || !CSS.highlights) return;
		// Like browser find: the match stays marked until the next click or key press.
		CSS.highlights.set(HIGHLIGHT, new Highlight(range));
		const clear = () => {
			CSS.highlights.delete(HIGHLIGHT);
			window.removeEventListener("pointerdown", clear, true);
			window.removeEventListener("keydown", clear, true);
		};
		window.addEventListener("pointerdown", clear, true);
		window.addEventListener("keydown", clear, true);
	};

	const choose = (index: number) => {
		if (fileMode) {
			const file = files[index];
			if (!file) return;
			onClose();
			openSource(file.path);
			return;
		}
		onClose();
		if (browsing) {
			const heading = headings[index];
			if (heading) onNavigate(heading.anchor);
			return;
		}
		const result = results[index];
		if (!result) return;
		if (result.type === "heading") onNavigate(headings[result.heading]!.anchor);
		else jumpToText(passages[result.passage]!, result.start, result.end);
	};

	// References in the selected row's shown text. The listbox owns Enter/arrow
	// navigation, so these links live in a sibling region (tab-reachable) and
	// opening one closes the palette instead of choosing the row.
	const selectedText = useMemo(() => {
		if (fileMode) return null;
		if (browsing) return headings[selected]?.text ?? null;
		const result = results[selected];
		if (!result) return null;
		if (result.type === "heading") return headings[result.heading]?.text ?? null;
		const passage = passages[result.passage];
		if (!passage) return null;
		const from = Math.max(0, result.start - 48);
		const to = Math.min(passage.text.length, result.end + 72);
		return passage.text.slice(from, to);
	}, [fileMode, browsing, headings, selected, results, passages]);
	const hasSelectedMentions = selectedText !== null && sourceMentions(selectedText).length > 0;

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		const step = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n") ? 1
			: event.key === "ArrowUp" || (event.ctrlKey && event.key === "p") ? -1 : 0;
		if (step) {
			event.preventDefault();
			if (count) setActive((selected + step + count) % count);
		} else if (event.key === "Enter") {
			event.preventDefault();
			choose(selected);
		} else if (event.key === "Escape") {
			event.preventDefault();
			onClose();
		}
	};

	const option = (index: number, icon: React.ReactNode, title: React.ReactNode, detail: React.ReactNode, label: string) => (
		<div key={index} id={`${id}-${index}`} role="option" aria-selected={index === selected} className="search-option"
			onMouseMove={() => setActive(index)} onClick={() => choose(index)}>
			{icon}
			<span className="search-option-label">
				<span className="search-option-title">{title}</span>
				{detail && <span className="search-option-detail">{detail}</span>}
			</span>
			<span className="search-option-cell">{label}</span>
		</div>
	);

	return (
		<div className="search-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
			<div className="search-panel" role="dialog" aria-label="Search notebook" onKeyDown={onKeyDown}>
				<input
					ref={inputRef}
					className="search-input"
					placeholder="Jump to a heading or word… or type @ to open a file"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					role="combobox"
					aria-expanded
					aria-controls={id}
					aria-autocomplete="list"
					aria-activedescendant={count ? `${id}-${selected}` : undefined}
					spellCheck={false}
				/>
				<div id={id} role="listbox" aria-label="Matches" className="search-list" ref={listRef}>
					{fileMode
						? files.slice(0, LIMIT).map((file, index) => {
							const slash = file.path.lastIndexOf("/");
							return option(index, <FileText size={15} aria-hidden="true" />, file.path.slice(slash + 1),
								slash === -1 ? null : file.path.slice(0, slash + 1), "");
						})
						: browsing
						? headings.map((heading, index) => option(index, <Hash size={15} aria-hidden="true" />,
							<span style={{ paddingLeft: `${(heading.level - 1) * 0.75}rem` }}>{heading.text}</span>, null, cellLabel(heading.cellId)))
						: results.map((result, index) => {
							if (result.type === "heading") {
								const heading = headings[result.heading]!;
								return option(index, <Hash size={15} aria-hidden="true" />,
									<Marked text={heading.text} positions={result.positions} />, null, cellLabel(heading.cellId));
							}
							const passage = passages[result.passage]!;
							const from = Math.max(0, result.start - 48);
							const to = Math.min(passage.text.length, result.end + 72);
							const snippet = passage.text.slice(from, to).replace(/\s+/g, " ");
							const word = passage.text.slice(result.start, result.end);
							return option(index, <Text size={15} aria-hidden="true" />,
								<Marked text={word} positions={result.positions} offset={result.start} />,
								<>{from > 0 && "…"}<Marked text={snippet} positions={result.positions} offset={from} />{to < passage.text.length && "…"}</>,
								cellLabel(passage.cellId));
						})}
				</div>
				{hasSelectedMentions && (
					<div
						className="search-mentions"
						role="group"
						aria-label="Referenced files"
					>
						<SourceOpenContext.Provider value={(path, fragment) => {
							openSource(path, fragment);
							onClose();
						}}>
							<MentionPreviews text={selectedText ?? ""} />
						</SourceOpenContext.Provider>
					</div>
				)}
				<div className="search-status">
					{fileMode
						? sourcesError ? <span role="alert">Couldn’t load workspace files. <button type="button" onClick={() => setAttempt((n) => n + 1)}>Retry</button></span>
						: !sources ? "Loading workspace files…"
						: files.length ? `${files.length > LIMIT ? `Top ${LIMIT} of ${files.length}` : files.length} ${files.length === 1 ? "file" : "files"}`
						: sources.files.length ? "No matching files" : "No workspace files found"
						: browsing
						? headings.length ? "Type to search headings and text · @ to open a file" : "No headings yet · type to search text · @ to open a file"
						: results.length ? `${results.length === LIMIT ? `Top ${LIMIT}` : results.length} ${results.length === 1 ? "match" : "matches"}` : "No matches"}
					<span>↑↓ choose · Enter {fileMode ? "open" : "jump"} · Esc close</span>
				</div>
			</div>
		</div>
	);
}
