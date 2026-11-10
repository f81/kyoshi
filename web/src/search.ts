/** Notebook search (⌘K): fzf-style fuzzy scoring over outline headings and
 * the words of rendered cells. Headings containing every typed word rank
 * first; looser heading matches compete with body text on score. */

export interface FuzzyMatch {
	score: number;
	/** Matched indices into the scored text, ascending. */
	positions: number[];
}

const SCORE_MATCH = 16;
const BONUS_BOUNDARY = 8;
const BONUS_CONSECUTIVE = 4;
const BONUS_WORD_END = 4;
const GAP_START = -3;
const GAP_EXTEND = -1;

const WORD_CHAR = /[\p{L}\p{N}]/u;
const isWordChar = (ch: string | undefined) => ch !== undefined && WORD_CHAR.test(ch);
/** Lowercase, and every separator (space, dash, colon…) becomes one interchangeable space. */
const fold = (ch: string) => (isWordChar(ch) ? ch.toLowerCase() : " ");

/** Best-scoring subsequence match of `query` in `text` (case-insensitive, separators interchangeable), or null. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
	const q = Array.from(query, fold).join("");
	const m = q.length;
	const n = text.length;
	if (m === 0 || m > n) return null;
	const t: string[] = new Array(n);
	for (let j = 0; j < n; j++) t[j] = fold(text[j]!);

	// Cheap rejection before the O(m·n) table.
	for (let i = 0, j = 0; i < m; i++, j++) {
		while (j < n && t[j] !== q[i]) j++;
		if (j === n) return null;
	}

	const bonus = new Int8Array(n);
	for (let j = 0; j < n; j++) {
		const prev = text[j - 1];
		const camel = prev !== undefined && prev === prev.toLowerCase() && prev !== prev.toUpperCase() && text[j] !== text[j]!.toLowerCase();
		if (isWordChar(text[j]) && (!isWordChar(prev) || camel)) bonus[j] = BONUS_BOUNDARY;
	}

	// score[i·n+j]: best score with q[i] matched at t[j]; from[]: where q[i-1] was matched;
	// run[]: boundary bonus at the start of the consecutive run ending at j (fzf carries it along).
	const NONE = -Infinity;
	const score = new Float64Array(m * n).fill(NONE);
	const from = new Int32Array(m * n).fill(-1);
	const run = new Int8Array(m * n);
	for (let i = 0; i < m; i++) {
		let carry = NONE; // best predecessor ending ≥1 char before j-1, gap-penalised to reach j
		let carryFrom = -1;
		for (let j = i; j < n; j++) {
			if (i > 0 && j >= 2) {
				const opened = score[(i - 1) * n + j - 2]! + GAP_START;
				carry += GAP_EXTEND;
				if (opened >= carry) {
					carry = opened;
					carryFrom = j - 2;
				}
			}
			if (t[j] !== q[i]) continue;
			if (i === 0) {
				score[j] = SCORE_MATCH + 2 * bonus[j]!;
				run[j] = bonus[j]!;
				continue;
			}
			const adjacent = score[(i - 1) * n + j - 1]!;
			const runBonus = Math.max(run[(i - 1) * n + j - 1]!, bonus[j]!);
			const viaAdjacent = adjacent + SCORE_MATCH + Math.max(runBonus, BONUS_CONSECUTIVE);
			const viaGap = carry + SCORE_MATCH + bonus[j]!;
			if (adjacent !== NONE && viaAdjacent >= viaGap) {
				score[i * n + j] = viaAdjacent;
				from[i * n + j] = j - 1;
				run[i * n + j] = runBonus;
			} else if (carry !== NONE) {
				score[i * n + j] = viaGap;
				from[i * n + j] = carryFrom;
				run[i * n + j] = bonus[j]!;
			}
		}
	}

	let best = NONE;
	let end = -1;
	for (let j = m - 1; j < n; j++) {
		const s = score[(m - 1) * n + j]!;
		if (s === NONE) continue;
		const total = s + (isWordChar(text[j]) && !isWordChar(text[j + 1]) ? BONUS_WORD_END : 0);
		if (total > best) {
			best = total;
			end = j;
		}
	}
	if (end === -1) return null;
	const positions = new Array<number>(m);
	for (let i = m - 1, j = end; i >= 0; i--) {
		positions[i] = j;
		j = from[i * n + j]!;
	}
	return { score: best, positions };
}

export interface SearchHeading {
	text: string;
}

/** Rendered text of one cell; `words` are [start, end) offsets into `text`. */
export interface SearchPassage {
	text: string;
	words: [number, number][];
}

export type SearchResult =
	/** `contains`: every typed word appears verbatim, which puts the heading above all other results. */
	| { type: "heading"; heading: number; score: number; positions: number[]; contains: boolean }
	| { type: "text"; passage: number; start: number; end: number; score: number; positions: number[] };

/** Word spans of `text` (letters/digits, joined by inner apostrophes). Hyphenated and dashed names are several words. */
export function wordsOf(text: string): [number, number][] {
	const out: [number, number][] = [];
	for (const match of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)) {
		out.push([match.index, match.index + match[0].length]);
	}
	return out;
}

/**
 * Ranks headings and word occurrences against `query`. A k-word query is
 * scored against every run of k consecutive words; the match must start in
 * the run's first word and end in its last, so each occurrence appears once.
 */
export function searchNotebook(
	query: string,
	headings: SearchHeading[],
	passages: SearchPassage[],
	limit: number,
): SearchResult[] {
	// Same tokenizer as the passages, so "brown-fors" spans two words like "Brown–Forsythe".
	const typed = wordsOf(query).map(([start, end]) => query.slice(start, end).toLowerCase());
	if (typed.length === 0) return [];
	const normalized = typed.join(" ");
	const span = typed.length;
	const results: SearchResult[] = [];
	headings.forEach((heading, index) => {
		const match = fuzzyMatch(normalized, heading.text);
		if (!match) return;
		const lower = heading.text.toLowerCase();
		const contains = typed.every((word) => lower.includes(word));
		results.push({ type: "heading", heading: index, score: match.score, positions: match.positions, contains });
	});
	passages.forEach((passage, index) => {
		const { words, text } = passage;
		for (let w = 0; w + span <= words.length; w++) {
			const start = words[w]![0];
			const end = words[w + span - 1]![1];
			const match = fuzzyMatch(normalized, text.slice(start, end));
			if (!match) continue;
			if (start + match.positions[0]! >= words[w]![1]) continue;
			if (start + match.positions[match.positions.length - 1]! < words[w + span - 1]![0]) continue;
			results.push({
				type: "text",
				passage: index,
				start,
				end,
				score: match.score,
				positions: match.positions.map((p) => p + start),
			});
		}
	});
	// Containing headings, then score, then the shorter text; stable sort keeps document order.
	const length = (r: SearchResult) => (r.type === "heading" ? headings[r.heading]!.text.length : r.end - r.start);
	const tier = (r: SearchResult) => (r.type === "heading" && r.contains ? 0 : 1);
	results.sort((a, b) => tier(a) - tier(b) || b.score - a.score || length(a) - length(b));
	return results.slice(0, limit);
}
