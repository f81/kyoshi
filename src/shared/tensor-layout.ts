/**
 * Lays out a parsed tensor program as a left-to-right tube diagram and returns
 * flat drawing primitives for `TensorView`. Browser-safe; the host tool also
 * runs it to reject drawings over `TENSOR_DIAGRAM_LIMITS.maxWidth/maxHeight`.
 *
 * Geometry: a tensor with axes [a0 … an-1] (outer → inner) is a stack of
 * nested bands centred on its data wire; axis at depth i has half-height
 * `CORE + (n - i) * STEP`, so the outermost tube is widest. Columns come from
 * the longest path from the inputs; values that skip columns get one dummy
 * per column (shared by all consumers, so fan-out branches from one ribbon).
 * Vertical positions alternate forward/backward passes that pull every item
 * toward the mean of its neighbours, then resolve overlaps with isotonic
 * regression (pool-adjacent-violators), which keeps order and minimal moves.
 */
import type { TensorNode, TensorProgram, TubeColor } from "./tensor-diagram.ts";

/** The view shrinks a diagram to the column width down to this scale, then scrolls. */
export const TENSOR_DIAGRAM_MIN_SCALE = 0.7;

const CORE = 3;
const STEP = 6.5;
const COL_GAP = 46;
/** Gap width per px of vertical travel for the steepest ribbon in a gap, capped. */
const SLOPE = 0.45;
const MAX_GAP = 260;
const ROW_GAP = 16;
const PAD = 14;
const GLYPH_R = 11;
const FAN_GAP = 8;

/** Vertical offset of branch `k` of `m` at a cat/split, for tensors with `n` axes. */
function fanOffset(k: number, m: number, n: number): number {
	return (k - (m - 1) / 2) * (2 * stackHalf(n) + FAN_GAP);
}

export type Prim =
	| { t: "band"; d: string; color: TubeColor }
	| { t: "rim"; d: string; color: TubeColor }
	| { t: "wire"; d: string }
	| { t: "box"; x: number; y: number; w: number; h: number; label: string; title: string; math: boolean }
	| { t: "circle"; cx: number; cy: number; label: string; title: string }
	| { t: "pent"; x: number; y: number; w: number; h: number; label: string; title: string }
	| { t: "tag"; x: number; y: number; w: number; h: number; label: string; title: string }
	| { t: "dot"; cx: number; cy: number; tone: "wire" | "perm" }
	| { t: "dash"; x: number; y1: number; y2: number }
	| { t: "text"; x: number; y: number; text: string; anchor: "start" | "middle" | "end"; tone: "name" | "note" | "perm" }
	| { t: "axes"; x: number; y: number; anchor: "start" | "end"; axes: { label: string; color: TubeColor }[] };

export interface Scene {
	width: number;
	height: number;
	prims: Prim[];
}

/** Approximate rendered width of a label (12.5px serif, `_` subscripts smaller). */
export function textWidth(label: string): number {
	const [base, sub] = splitSub(label);
	return base.length * 7.6 + (sub ? sub.length * 5.6 + 1 : 0);
}

/** `W_Q` → ["W", "Q"]; `W_{QK}` → ["W", "QK"]. */
export function splitSub(label: string): [string, string | undefined] {
	const i = label.indexOf("_");
	if (i <= 0 || i === label.length - 1) return [label, undefined];
	return [label.slice(0, i), label.slice(i + 1).replace(/^\{(.*)\}$/, "$1")];
}

const half = (depth: number, n: number) => CORE + (n - depth) * STEP;
const stackHalf = (n: number) => CORE + n * STEP;

type Pt = { x: number; y: number; h: number };

/** Smooth path through points with horizontal tangents at each point. */
function curve(pts: { x: number; y: number }[], move = true): string {
	let d = move ? `M${pts[0]!.x.toFixed(1)},${pts[0]!.y.toFixed(1)}` : `L${pts[0]!.x.toFixed(1)},${pts[0]!.y.toFixed(1)}`;
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!;
		const b = pts[i]!;
		const mx = (a.x + b.x) / 2;
		d +=
			a.y === b.y
				? ` L${b.x.toFixed(1)},${b.y.toFixed(1)}`
				: ` C${mx.toFixed(1)},${a.y.toFixed(1)} ${mx.toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
	}
	return d;
}

/** Isotonic regression (non-decreasing) by pool-adjacent-violators. */
function isotonic(t: number[]): number[] {
	const blocks: { sum: number; n: number }[] = [];
	for (const v of t) {
		blocks.push({ sum: v, n: 1 });
		while (blocks.length > 1) {
			const b = blocks[blocks.length - 1]!;
			const a = blocks[blocks.length - 2]!;
			if (a.sum / a.n <= b.sum / b.n) break;
			blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, n: a.n + b.n });
		}
	}
	return blocks.flatMap((b) => Array<number>(b.n).fill(b.sum / b.n));
}

interface Item {
	key: string;
	layer: number;
	/** Op node index; -1 for dummies and sinks. */
	node: number;
	/** Value this dummy/sink carries. */
	value?: string;
	sink?: boolean;
	w: number;
	/** Vertical extent above/below the wire, used for spacing. */
	ext: number;
	/** In/out port offsets from the item's left x. */
	inX: number;
	outX: number;
	x: number;
	y: number;
	preds: Item[];
	succs: Item[];
}

export function layoutTensorDiagram(program: TensorProgram): Scene {
	const { nodes, values } = program;
	const axisById = new Map(program.axes.map((a) => [a.id, a]));
	const axesOf = (name: string) => values[name]!.axes;

	// Consumers per value.
	const consumers = new Map<string, number[]>();
	for (const name of Object.keys(values)) consumers.set(name, []);
	nodes.forEach((node, i) => node.inputs.forEach((v) => consumers.get(v)!.push(i)));

	// Layers: longest path from the inputs.
	const layerOf: number[] = [];
	nodes.forEach((node, i) => {
		layerOf[i] = node.inputs.reduce((m, v) => Math.max(m, layerOf[values[v]!.producer]! + 1), 0);
	});
	const sinks = Object.keys(values).filter((v) => consumers.get(v)!.length === 0);
	const sinkLayer = Math.max(0, ...layerOf) + 1;
	const layerCount = sinkLayer + 1;

	// Op items.
	const items: Item[] = [];
	const opItem: Item[] = [];
	nodes.forEach((node, i) => {
		const g = opGeometry(node, axesOf);
		const item: Item = { key: `n${i}`, layer: layerOf[i]!, node: i, ...g, x: 0, y: 0, preds: [], succs: [] };
		items.push(item);
		opItem[i] = item;
	});
	const sinkItem = new Map<string, Item>();
	for (const v of sinks) {
		const n = axesOf(v).length;
		const item: Item = {
			key: `s${v}`,
			layer: sinkLayer,
			node: -1,
			value: v,
			sink: true,
			w: textWidth(v) + 10,
			ext: Math.max(stackHalf(n) + 16, 12),
			inX: 0,
			outX: 0,
			x: 0,
			y: 0,
			preds: [],
			succs: [],
		};
		items.push(item);
		sinkItem.set(v, item);
	}

	// Ribbons: per value, a chain producer → dummies → …, consumers branch off it.
	interface Seg {
		from: Item;
		to: Item;
		value: string;
	}
	const segs: Seg[] = [];
	const link = (from: Item, to: Item, value: string) => {
		segs.push({ from, to, value });
		from.succs.push(to);
		to.preds.push(from);
	};
	for (const [v, info] of Object.entries(values)) {
		const producer = opItem[info.producer]!;
		const targets = consumers.get(v)!.map((c) => opItem[c]!);
		if (sinkItem.has(v)) targets.push(sinkItem.get(v)!);
		const maxLayer = Math.max(...targets.map((t) => t.layer));
		const chain: Item[] = [producer];
		for (let L = producer.layer + 1; L < maxLayer; L++) {
			const dummy: Item = {
				key: `d${v}@${L}`,
				layer: L,
				node: -1,
				value: v,
				w: 0,
				ext: stackHalf(axesOf(v).length) + 4,
				inX: 0,
				outX: 0,
				x: 0,
				y: 0,
				preds: [],
				succs: [],
			};
			items.push(dummy);
			link(chain.at(-1)!, dummy, v);
			chain.push(dummy);
		}
		const seen = new Set<Item>();
		for (const t of targets) {
			if (seen.has(t)) continue; // same value used twice by one op
			seen.add(t);
			link(chain[t.layer - producer.layer - 1]!, t, v);
		}
	}

	// Columns.
	const layers: Item[][] = Array.from({ length: layerCount }, () => []);
	for (const item of items) layers[item.layer]!.push(item);
	const colW = layers.map((l) => Math.max(0, ...l.map((i) => i.w)));
	const rank = new Map(items.map((it, i) => [it, i]));

	// Vertical placement (ties keep source order).
	const place = (layer: Item[], desired: Map<Item, number>) => {
		layer.sort((a, b) => desired.get(a)! - desired.get(b)! || rank.get(a)! - rank.get(b)!);
		const offsets: number[] = [0];
		for (let i = 1; i < layer.length; i++) offsets[i] = offsets[i - 1]! + layer[i - 1]!.ext + layer[i]!.ext + ROW_GAP;
		const z = isotonic(layer.map((it, i) => desired.get(it)! - offsets[i]!));
		layer.forEach((it, i) => (it.y = z[i]! + offsets[i]!));
	};
	const mean = (xs: Item[], fallback: number) => (xs.length ? xs.reduce((s, i) => s + i.y, 0) / xs.length : fallback);
	// Initial: stack the first layer in source order, then pull layers forward.
	{
		const first = layers[0]!;
		const desired = new Map<Item, number>();
		first.forEach((it, i) => desired.set(it, i));
		place(first, desired);
	}
	const sweep = (dir: "fwd" | "bwd") => {
		const order = dir === "fwd" ? [...layers.keys()] : [...layers.keys()].reverse();
		for (const L of order) {
			const layer = layers[L]!;
			const desired = new Map<Item, number>();
			for (const it of layer) {
				const nb = dir === "fwd" ? it.preds : it.succs;
				const other = dir === "fwd" ? it.succs : it.preds;
				desired.set(it, nb.length ? mean(nb, it.y) * 0.75 + mean(other.length ? other : nb, it.y) * 0.25 : it.y);
			}
			place(layer, desired);
		}
	};
	for (let L = 1; L < layerCount; L++) {
		const layer = layers[L]!;
		const desired = new Map<Item, number>();
		layer.forEach((it, i) => desired.set(it, it.preds.length ? mean(it.preds, 0) : i * 40));
		place(layer, desired);
	}
	for (let k = 0; k < 4; k++) {
		sweep("bwd");
		sweep("fwd");
	}

	// Horizontal placement. A gap widens with the steepest ribbon crossing it so
	// wide fan-outs stay legible instead of collapsing into a vertical sheaf.
	const gap = Array<number>(layerCount).fill(COL_GAP);
	for (const it of items) {
		for (const s of it.succs) gap[it.layer] = Math.max(gap[it.layer]!, Math.min(Math.abs(s.y - it.y) * SLOPE, MAX_GAP));
	}
	const colX: number[] = [];
	let cursor = PAD;
	for (let L = 0; L < layerCount; L++) {
		colX[L] = cursor;
		cursor += colW[L]! + (L < layerCount - 1 ? gap[L]! : 0);
	}
	for (const item of items) {
		const L = item.layer;
		if (item.w === 0) {
			// Dummies span their column as a straight ribbon.
			item.x = colX[L]!;
			item.inX = 0;
			item.outX = colW[L]!;
		} else if (item.sink) item.x = colX[L]!;
		else item.x = colX[L]! + (colW[L]! - item.w) / 2;
	}
	// Normalise.
	const top = Math.min(...items.map((i) => i.y - i.ext));
	const bottom = Math.max(...items.map((i) => i.y + i.ext));
	const shift = PAD + 4 - top;
	for (const it of items) it.y += shift;
	const height = bottom - top + 2 * PAD + 8;
	const width = Math.max(...items.map((i) => i.x + i.w)) + PAD;

	// ---- Drawing ----
	// Ribbons are drawn whole (bands outer → inner, rims, wire) in sequence so a
	// later ribbon passes over an earlier one, as in the paper's figures.
	const ribbons: Prim[] = [];
	const glyphs: Prim[] = [];
	const labels: Prim[] = [];

	/** Draws a tensor along a path whose per-axis half-heights may vary (morphs). */
	const drawStack = (axisPaths: { axis: string; pts: Pt[] }[], wire: { x: number; y: number }[]) => {
		const outerFirst = [...axisPaths].sort((a, b) => Math.max(...b.pts.map((p) => p.h)) - Math.max(...a.pts.map((p) => p.h)));
		const rims: Prim[] = [];
		for (const { axis, pts } of outerFirst) {
			const color = axisById.get(axis)!.color;
			const topPts = pts.map((p) => ({ x: p.x, y: p.y - p.h }));
			const botPts = pts.map((p) => ({ x: p.x, y: p.y + p.h })).reverse();
			ribbons.push({ t: "band", d: `${curve(topPts)} ${curve(botPts, false)} Z`, color });
			rims.push({ t: "rim", d: curve(topPts), color });
		}
		ribbons.push(...rims, { t: "wire", d: curve(wire) });
	};
	/** Constant-shape stack along waypoints. */
	const drawRibbon = (axes: string[], pts: { x: number; y: number }[]) => {
		const n = axes.length;
		drawStack(
			axes.map((axis, i) => ({ axis, pts: pts.map((p) => ({ ...p, h: half(i, n) })) })),
			pts,
		);
	};
	/** Stack morphing from axes `a` at x0 to axes `b` at x1 (axes appear/vanish at the wire). */
	const drawMorph = (a: string[], b: string[], x0: number, x1: number, y: number) => {
		const all = [...b, ...a.filter((ax) => !b.includes(ax))];
		drawStack(
			all.map((axis) => {
				const ia = a.indexOf(axis);
				const ib = b.indexOf(axis);
				return {
					axis,
					pts: [
						{ x: x0, y, h: ia < 0 ? 0 : half(ia, a.length) },
						{ x: x1, y, h: ib < 0 ? 0 : half(ib, b.length) },
					],
				};
			}),
			[
				{ x: x0, y },
				{ x: x1, y },
			],
		);
	};
	const axisTag = (axes: string[]) => axes.map((id) => ({ label: axisById.get(id)!.label, color: axisById.get(id)!.color }));

	/** Port offset where a segment meets a split output / cat input. */
	const fanDy = (nodeIdx: number, value: string, side: "in" | "out"): number => {
		const node = nodes[nodeIdx];
		if (!node) return 0;
		const names = side === "out" && node.op === "split" ? node.outputs : side === "in" && node.op === "cat" ? node.inputs : null;
		return names ? fanOffset(names.indexOf(value), names.length, axesOf(value).length) : 0;
	};

	// Ribbon segments; a value's name sits above the start of its first segment.
	const named = new Set<string>();
	const branches = new Map<string, number>();
	for (const s of segs) {
		const a = { x: s.from.x + s.from.outX, y: s.from.y + fanDy(s.from.node, s.value, "out") };
		const b = { x: s.to.x + s.to.inX, y: s.to.y + fanDy(s.to.node, s.value, "in") };
		drawRibbon(axesOf(s.value), [a, b]);
		const key = `${s.from.key}:${s.value}`;
		branches.set(key, (branches.get(key) ?? 0) + 1);
		if (branches.get(key) === 2) glyphs.push({ t: "dot", cx: a.x + 3, cy: a.y, tone: "wire" });
		const op = s.from.node >= 0 ? nodes[s.from.node]!.op : undefined;
		if (op && op !== "input" && !sinkItem.has(s.value) && !named.has(s.value)) {
			named.add(s.value);
			labels.push({ t: "text", x: a.x + 6, y: a.y - stackHalf(axesOf(s.value).length) - 4, text: s.value, anchor: "start", tone: "note" });
		}
	}
	// Dummies: straight run across their column.
	for (const it of items) {
		if (it.w !== 0 || !it.value) continue;
		drawRibbon(axesOf(it.value), [
			{ x: it.x, y: it.y },
			{ x: it.x + it.outX, y: it.y },
		]);
	}
	// Sinks.
	for (const it of items) {
		if (!it.sink) continue;
		const ax = axesOf(it.value!);
		labels.push({ t: "text", x: it.x + 6, y: it.y + 4.5, text: it.value!, anchor: "start", tone: "name" });
		if (ax.length) labels.push({ t: "axes", x: it.x - 4, y: it.y - stackHalf(ax.length) - 4, anchor: "end", axes: axisTag(ax) });
	}

	// Ops.
	nodes.forEach((node, i) => drawOp(node, opItem[i]!, { axesOf, drawRibbon, drawMorph, glyphs, labels, axisTag }));

	return { width, height, prims: [...ribbons, ...glyphs, ...labels] };
}

interface OpGeometry {
	w: number;
	ext: number;
	inX: number;
	outX: number;
}

function opGeometry(node: TensorNode, axesOf: (v: string) => string[]): OpGeometry {
	const inAxes = node.inputs.map(axesOf);
	const n = inAxes[0]?.length ?? 0;
	const outN = Math.max(0, ...node.outputs.map((v) => axesOf(v).length));
	const maxStack = stackHalf(Math.max(n, outN, ...inAxes.map((a) => a.length)));
	const note = 14;
	switch (node.op) {
		case "input": {
			const tw = textWidth(node.label) + 20;
			return { w: tw + 8, ext: Math.max(13, stackHalf(outN) + note + 2), inX: 0, outX: tw + 8 };
		}
		case "map": {
			const w = Math.max(20, textWidth(node.label) + 12) + 20;
			const h = node.on.length ? half(inAxes[0]!.indexOf(node.on[0]!), n) + 3 : 10;
			return { w, ext: Math.max(h, maxStack) + note, inX: 0, outX: w };
		}
		case "box": {
			const w = Math.max(30, textWidth(node.label) + 18);
			return { w, ext: maxStack + 5 + note, inX: 0, outX: w };
		}
		case "einsum": {
			const contracted = node.on.length > 0;
			const sw = contracted ? Math.max(22, textWidth("Σ") + 14) : 0;
			const w = GLYPH_R + 4 + GLYPH_R + (contracted ? 22 + sw : 0) + 16;
			const union = node.outputs.map(axesOf)[0]!.length + node.on.length;
			return { w, ext: Math.max(stackHalf(union), maxStack, GLYPH_R) + note, inX: GLYPH_R + 4, outX: w };
		}
		case "mul":
		case "add": {
			const w = 2 * GLYPH_R + 4 + 16;
			return { w, ext: Math.max(maxStack, GLYPH_R) + note, inX: GLYPH_R + 4, outX: w };
		}
		case "reduce": {
			const pw = Math.max(22, textWidth(node.label) + 16);
			const w = 18 + pw + 16;
			return { w, ext: Math.max(maxStack, 11) + note, inX: 0, outX: w };
		}
		case "repeat":
			return { w: 52, ext: maxStack + note, inX: 0, outX: 52 };
		case "rearrange":
			return { w: 60, ext: maxStack + note, inX: 0, outX: 60 };
		case "cat":
		case "split": {
			const m = node.op === "cat" ? node.inputs.length : node.outputs.length;
			return { w: 40, ext: (m * (2 * maxStack + FAN_GAP)) / 2 + note, inX: 0, outX: 40 };
		}
		case "perm":
			return { w: 28, ext: maxStack + note + 4, inX: 0, outX: 28 };
	}
}

interface DrawCtx {
	axesOf: (v: string) => string[];
	drawRibbon: (axes: string[], pts: { x: number; y: number }[]) => void;
	drawMorph: (a: string[], b: string[], x0: number, x1: number, y: number) => void;
	glyphs: Prim[];
	labels: Prim[];
	axisTag: (axes: string[]) => { label: string; color: TubeColor }[];
}

function drawOp(node: TensorNode, it: Item, ctx: DrawCtx): void {
	const { axesOf, drawRibbon, drawMorph, glyphs, labels } = ctx;
	const x = it.x;
	const y = it.y;
	const title = `line ${node.line}: ${node.text}`;
	const inA = node.inputs[0] ? axesOf(node.inputs[0]) : [];
	const outA = axesOf(node.outputs[0]!);
	const run = (axes: string[], x0: number, x1: number) =>
		drawRibbon(axes, [
			{ x: x0, y },
			{ x: x1, y },
		]);
	const note = (text: string, cx: number, axes: string[]) =>
		labels.push({ t: "text", x: cx, y: y - stackHalf(axes.length) - 5, text, anchor: "middle", tone: "note" });

	switch (node.op) {
		case "input": {
			const tw = it.outX - 8;
			const h = Math.max(22, 2 * stackHalf(outA.length) - 2);
			run(outA, x + tw - 2, x + it.outX);
			glyphs.push({ t: "tag", x, y: y - h / 2, w: tw, h, label: node.label, title });
			if (outA.length) labels.push({ t: "axes", x: x + tw + 4, y: y - stackHalf(outA.length) - 4, anchor: "start", axes: ctx.axisTag(outA) });
			return;
		}
		case "map": {
			run(inA, x, x + it.w);
			const bw = it.w - 20;
			const hh = node.on.length ? half(inA.indexOf(node.on[0]!), inA.length) + 3 : 10;
			glyphs.push({ t: "box", x: x + 10, y: y - hh, w: bw, h: 2 * hh, label: node.label, title, math: true });
			return;
		}
		case "box": {
			const hh = Math.max(stackHalf(Math.max(outA.length, ...node.inputs.map((v) => axesOf(v).length))) + 5, 12);
			glyphs.push({ t: "box", x, y: y - hh, w: it.w, h: 2 * hh, label: node.label, title, math: true });
			return;
		}
		case "einsum": {
			const cx = x + it.inX;
			const union = [...outA, ...node.on];
			if (node.on.length) {
				const px = cx + GLYPH_R + 22;
				const pw = Math.max(22, textWidth("Σ") + 14);
				run(union, cx, px);
				drawMorph(union, outA, px, px + pw, y);
				run(outA, px + pw, x + it.outX);
				const sumTitle = `${title}\nsums over ${node.on.join(", ")}`;
				glyphs.push({ t: "circle", cx, cy: y, label: node.label, title: sumTitle });
				glyphs.push({ t: "pent", x: px, y: y - 10, w: pw, h: 20, label: "Σ", title: sumTitle });
			} else {
				drawMorph(union, outA, cx, x + it.outX, y);
				glyphs.push({ t: "circle", cx, cy: y, label: node.label, title });
			}
			return;
		}
		case "mul":
		case "add": {
			const cx = x + it.inX;
			run(outA, cx, x + it.outX);
			glyphs.push({ t: "circle", cx, cy: y, label: node.label, title });
			return;
		}
		case "reduce": {
			const pw = it.w - 34;
			const px = x + 18;
			run(inA, x, px + pw / 2 - 6);
			drawMorph(inA, outA, px + pw / 2 - 6, px + pw + 6, y);
			run(outA, px + pw + 6, x + it.w);
			glyphs.push({ t: "pent", x: px, y: y - 10, w: pw, h: 20, label: node.label, title: `${title}\nremoves ${node.on.join(", ")}` });
			return;
		}
		case "repeat": {
			run(inA, x, x + 8);
			drawMorph(inA, outA, x + 8, x + 44, y);
			run(outA, x + 44, x + it.w);
			glyphs.push({ t: "dot", cx: x + 8, cy: y, tone: "wire" });
			note(node.label || "repeat", x + it.w / 2, outA);
			return;
		}
		case "rearrange": {
			drawMorph(inA, outA, x, x + it.w, y);
			note(node.label || "rearrange", x + it.w / 2, inA.length > outA.length ? inA : outA);
			return;
		}
		case "cat":
		case "split": {
			const names = node.op === "cat" ? node.inputs : node.outputs;
			const axes = node.op === "cat" ? outA : inA;
			names.forEach((_, k) => {
				const dy = fanOffset(k, names.length, axes.length);
				drawRibbon(
					axes,
					node.op === "cat"
						? [
								{ x, y: y + dy },
								{ x: x + it.w, y },
							]
						: [
								{ x, y },
								{ x: x + it.w, y: y + dy },
							],
				);
			});
			const tag = node.label || `${node.op} ${node.on[0]}`;
			labels.push({
				t: "text",
				x: x + it.w / 2,
				y: y + fanOffset(0, names.length, axes.length) - stackHalf(axes.length) - 5,
				text: tag,
				anchor: "middle",
				tone: "note",
			});
			return;
		}
		case "perm": {
			run(inA, x, x + it.w);
			const h = half(inA.indexOf(node.on[0]!), inA.length);
			const px = x + it.w / 2;
			glyphs.push({ t: "dash", x: px, y1: y - h, y2: y + h });
			glyphs.push({ t: "dot", cx: px, cy: y - h, tone: "perm" });
			glyphs.push({ t: "dot", cx: px, cy: y + h, tone: "perm" });
			labels.push({ t: "text", x: px, y: y - h - 6, text: node.label, anchor: "middle", tone: "perm" });
			return;
		}
	}
}
