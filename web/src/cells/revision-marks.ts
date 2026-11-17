/** What an Ask revision changed, found by diffing the words of the cell as
 * rendered before and after: both sides come from the same view, so Markdown,
 * math, and chrome line up and only the revised words differ. Changed words are
 * painted with the CSS Highlight API (no DOM mutation inside React-owned
 * nodes); the caller draws gutter bars from the returned spans. */

/** Never part of the revised text: UI controls, diagrams, KaTeX's hidden MathML, the revision card. */
const SKIP = "svg, button, input, textarea, select, .katex-mathml, [data-testid='md-mermaid'], .cell-revision-status, .cell-revision-marks, .cell-revision-before";

interface Token {
	key: string;
	/** A text node with the word's offsets, or a whole KaTeX element (one token per formula). */
	node: Node;
	start: number;
	end: number;
}

function tokens(root: Element): Token[] {
	const out: Token[] = [];
	const walk = (node: Node) => {
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.nodeType === Node.TEXT_NODE) {
				for (const m of (child.nodeValue ?? "").matchAll(/\S+/g)) {
					out.push({ key: m[0], node: child, start: m.index, end: m.index + m[0].length });
				}
			} else if (child instanceof Element && !child.matches(SKIP)) {
				if (child.classList.contains("katex")) {
					const tex = child.querySelector("annotation")?.textContent ?? child.textContent ?? "";
					out.push({ key: `$${tex}`, node: child, start: -1, end: -1 });
				} else {
					walk(child);
				}
			}
		}
	};
	walk(root);
	return out;
}

/** The rendered words of `root`, compared against a later render by {@link markChanges}. */
export function renderedWords(root: Element): string[] {
	return tokens(root).map((t) => t.key);
}

/** Beyond this many LCS cells the middle is marked changed wholesale. */
const MAX_DIFF_CELLS = 4_000_000;

/** For each `next` index: whether it was inserted, and whether words were removed right before it. */
function diff(prev: string[], next: string[]): { inserted: boolean[]; removedBefore: boolean[] } {
	const inserted = next.map(() => false);
	const removedBefore = new Array<boolean>(next.length + 1).fill(false);
	let head = 0;
	while (head < prev.length && head < next.length && prev[head] === next[head]) head++;
	let tail = 0;
	while (tail < prev.length - head && tail < next.length - head && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
	const n = prev.length - head - tail;
	const m = next.length - head - tail;
	if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) {
		for (let j = 0; j < m; j++) inserted[head + j] = true;
		if (n > 0) removedBefore[head] = true;
		return { inserted, removedBefore };
	}
	// lcs[i][j]: LCS length of prev[head+i..] and next[head+j..].
	const w = m + 1;
	const lcs = new Uint32Array((n + 1) * w);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			lcs[i * w + j] = prev[head + i] === next[head + j]
				? lcs[(i + 1) * w + j + 1] + 1
				: Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
		}
	}
	let i = 0;
	let j = 0;
	while (i < n || j < m) {
		if (i < n && j < m && prev[head + i] === next[head + j]) {
			i++;
			j++;
		} else if (j < m && (i === n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) {
			inserted[head + j++] = true;
		} else {
			removedBefore[head + j] = true;
			i++;
		}
	}
	return { inserted, removedBefore };
}

function rangeOf(from: Token, to: Token): Range {
	const range = document.createRange();
	if (from.start < 0) range.setStartBefore(from.node);
	else range.setStart(from.node, from.start);
	if (to.end < 0) range.setEndAfter(to.node);
	else range.setEnd(to.node, to.end);
	return range;
}

/** Changed words of `root` compared with `previous` (from {@link renderedWords}):
 * `inserted` ranges cover new or rewritten words; `removed` ranges cover the
 * word next to a pure deletion, so the caller can still mark where text went. */
export function markChanges(root: Element, previous: string[]): { inserted: Range[]; removed: Range[] } {
	const next = tokens(root);
	const { inserted, removedBefore } = diff(previous, next.map((t) => t.key));
	const result: { inserted: Range[]; removed: Range[] } = { inserted: [], removed: [] };
	for (let j = 0; j < next.length; ) {
		if (!inserted[j]) {
			if (removedBefore[j]) result.removed.push(rangeOf(next[j]!, next[j]!));
			j++;
			continue;
		}
		const start = j;
		while (j + 1 < next.length && inserted[j + 1]) j++;
		result.inserted.push(rangeOf(next[start]!, next[j]!));
		j++;
	}
	// Removed at the very end: mark the last word.
	if (removedBefore[next.length] && next.length > 0) result.removed.push(rangeOf(next.at(-1)!, next.at(-1)!));
	return result;
}

/** One registry entry for every revised cell; each cell adds and removes its own ranges. */
const HIGHLIGHT = "kyoshi-revised";
let shared: Highlight | null | undefined;
export function revisedHighlight(): Highlight | null {
	if (shared === undefined) {
		shared = typeof Highlight === "undefined" || !CSS.highlights ? null : new Highlight();
		if (shared) CSS.highlights.set(HIGHLIGHT, shared);
	}
	return shared;
}
