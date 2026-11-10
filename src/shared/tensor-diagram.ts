/**
 * Tensor (tube) diagram language — browser-safe. A small line-based dataflow
 * language an agent writes; the web view lays it out as left-to-right ribbon
 * diagrams in the style of "Graphical einops" (arXiv:2605.31485): every
 * tensor axis is a coloured tube nested around a data wire, outermost axis
 * first, and operations act on the tubes.
 *
 * `TENSOR_DIAGRAM_SYNTAX` is the agent-facing reference (sent as the host tool
 * description); keep it in sync with `parseTensorDiagram`.
 */

export const TUBE_COLORS = ["orange", "blue", "pink", "green", "purple", "teal", "yellow", "red", "gray"] as const;
export type TubeColor = (typeof TUBE_COLORS)[number];

export interface TensorAxis {
	id: string;
	/** Display text; `_` starts a subscript (`T_q`). Defaults to the id. */
	label: string;
	color: TubeColor;
	desc?: string;
}

export type TensorOpKind =
	| "input"
	| "map"
	| "box"
	| "einsum"
	| "mul"
	| "add"
	| "reduce"
	| "repeat"
	| "rearrange"
	| "cat"
	| "split"
	| "perm";

export interface TensorNode {
	/** 1-based source line. */
	line: number;
	/** Source line text, trimmed (tooltips). */
	text: string;
	op: TensorOpKind;
	/** Consumed value names, in argument order. */
	inputs: string[];
	/** Produced value names. */
	outputs: string[];
	/** Glyph text: box/map label, reduce algebra (Σ, max…), perm symbol. */
	label: string;
	/** Axes the op acts on: map/softmax `over`, reduce `over`, cat/split/perm `on`, einsum contracted axes. */
	on: string[];
}

export interface TensorValue {
	name: string;
	/** Outer → inner. */
	axes: string[];
	/** Index into `nodes` of the producer. */
	producer: number;
}

export interface TensorProgram {
	axes: TensorAxis[];
	nodes: TensorNode[];
	values: Record<string, TensorValue>;
}

/** `maxWidth`/`maxHeight`: natural drawing size budget in px (checked by the host tool after layout). */
export const TENSOR_DIAGRAM_LIMITS = {
	lines: 120,
	chars: 6000,
	nodes: 60,
	axesPerTensor: 6,
	label: 24,
	axisLabel: 12,
	desc: 60,
	maxWidth: 2400,
	maxHeight: 1400,
} as const;

export const TENSOR_DIAGRAM_SYNTAX = `One statement per line; \`#\` starts a comment. Tensors flow left to right; each axis is drawn as a coloured tube around the data wire, outermost axis first.

axis <id> [color=<${TUBE_COLORS.join("|")}>] [label="T_q"] [desc="query positions"]
  Optional; undeclared axes get the next free colour. \`_\` in a label makes a subscript. Give axes that play the same role (all sequence axes) the same colour.

Statements (axes lists are space-separated, outer → inner; names are identifiers and must be defined before use, each defined once):
  X = input b t d                 a named input tensor
  Y = map "ReLU" X                pointwise function (box inside the tubes)
  Y = map "f" X over t            function acting along axis t (box spans tube t)
  Y = softmax X over t            same as map "σ" X over t (default: innermost axis)
  Y = box "W_Q" X -> b t h        tube-to-tube box: linear layer, any learned/opaque map; several inputs allowed; default output axes = first input's
  Y = einsum A B -> b t s         multiply, then sum over every input axis missing from the output (×Σ gadget)
  Y = mul A B  /  Y = add A B     elementwise with broadcasting; output = union of axes (or give -> axes)
  Y = reduce sum X over t         sum|mean|max|min|prod or a quoted label; removes the axes
  Y = repeat X -> b n t d         broadcast: adds new axes (sock)
  Y = rearrange X -> t b d        reorder/reshape axes (tubes cross)
  Y = cat A B on t                concatenate along t (pants); inputs share axes
  A B = split X on t              slice along t (copants)
  Y = perm X on t ["π"]           permutation marker on axis t (spectacles), for equivariance arguments
Values never consumed are drawn as outputs at the right edge. Names render with \`_\` subscripts too (W_Q).
Keep it readable: names and axis ids ≤ 16 characters, box labels ≤ ${TENSOR_DIAGRAM_LIMITS.label}, axis labels ≤ ${TENSOR_DIAGRAM_LIMITS.axisLabel}; put explanations in the caption. A diagram is rejected when its drawing would exceed ${TENSOR_DIAGRAM_LIMITS.maxWidth}×${TENSOR_DIAGRAM_LIMITS.maxHeight} px (about 25 steps in a row, or about 12 parallel branches); show one block or stage per diagram and use several calls for a full model.

Example (single-head attention):
  axis t color=orange label="T"
  axis s color=orange label="S" desc="key/value positions"
  axis d color=blue desc="embedding"
  X = input t d
  M = input s d
  Q = box "W_Q" X
  K = box "W_K" M
  V = box "W_V" M
  S = einsum Q K -> t s
  A = softmax S over s
  O = einsum A V -> t d`;

const OPS: Record<string, true> = {
	input: true,
	map: true,
	softmax: true,
	box: true,
	einsum: true,
	mul: true,
	add: true,
	reduce: true,
	repeat: true,
	rearrange: true,
	cat: true,
	split: true,
	perm: true,
};

const REDUCE_LABELS: Record<string, string> = { sum: "Σ", mean: "mean", max: "max", min: "min", prod: "Π" };

const IDENT = /^[A-Za-z_][A-Za-z0-9_']{0,15}$/;

type Token = { text: string; quoted: boolean };

function tokenize(line: string): Token[] | string {
	const tokens: Token[] = [];
	let i = 0;
	while (i < line.length) {
		const ch = line[i]!;
		if (ch === " " || ch === "\t" || ch === ",") {
			i++;
			continue;
		}
		if (ch === "#") break;
		if (ch === '"') {
			const end = line.indexOf('"', i + 1);
			if (end < 0) return "unterminated string";
			tokens.push({ text: line.slice(i + 1, end), quoted: true });
			i = end + 1;
			continue;
		}
		if (ch === "(" || ch === ")" || ch === "[" || ch === "]") {
			return ch === "(" || ch === ")"
				? "grouped axes like (h d) are not supported; declare the merged axis (axis hd) and use `rearrange X -> b hd`"
				: "write axes without brackets: `input b t d`";
		}
		if (line.startsWith("->", i)) {
			tokens.push({ text: "->", quoted: false });
			i += 2;
			continue;
		}
		if (ch === "=") {
			tokens.push({ text: "=", quoted: false });
			i++;
			continue;
		}
		let j = i;
		while (j < line.length && !" \t,#\"()[]=".includes(line[j]!) && !line.startsWith("->", j)) j++;
		tokens.push({ text: line.slice(i, j), quoted: false });
		i = j;
	}
	return tokens;
}

export function parseTensorDiagram(source: string): { program?: TensorProgram; errors: string[] } {
	const errors: string[] = [];
	const axes: TensorAxis[] = [];
	const axisById = new Map<string, TensorAxis>();
	const nodes: TensorNode[] = [];
	const values: Record<string, TensorValue> = {};
	const definedAt = new Map<string, number>();
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	if (source.length > TENSOR_DIAGRAM_LIMITS.chars || lines.length > TENSOR_DIAGRAM_LIMITS.lines) {
		return {
			errors: [
				`source too long (${lines.length} lines, ${source.length} characters; max ${TENSOR_DIAGRAM_LIMITS.lines} lines, ${TENSOR_DIAGRAM_LIMITS.chars} characters); split it into several diagrams`,
			],
		};
	}

	const declareAxis = (id: string, opts: { color?: TubeColor; label?: string; desc?: string } = {}): TensorAxis => {
		const used = new Set(axes.map((a) => a.color));
		const color = opts.color ?? TUBE_COLORS.find((c) => !used.has(c)) ?? TUBE_COLORS[axes.length % TUBE_COLORS.length]!;
		const axis: TensorAxis = { id, label: opts.label ?? id, color, ...(opts.desc ? { desc: opts.desc } : {}) };
		axes.push(axis);
		axisById.set(id, axis);
		return axis;
	};

	lines.forEach((raw, idx) => {
		const lineNo = idx + 1;
		const text = raw.trim();
		const echo = text.length > 80 ? `${text.slice(0, 77)}…` : text;
		const fail = (msg: string) => errors.push(`line ${lineNo}: ${msg}  →  ${echo}`);
		if (!text || text.startsWith("#")) return;

		// axis declarations: `axis id key=value…`
		if (/^axis\s/.test(text)) {
			const m = /^axis\s+(\S+)(.*)$/.exec(text)!;
			const id = m[1]!;
			if (!IDENT.test(id)) return fail(`axis id "${id}" must be an identifier of at most 16 characters`);
			if (axisById.has(id)) return fail(`axis ${id} is already declared (declare axes before using them)`);
			const opts: { color?: TubeColor; label?: string; desc?: string } = {};
			const rest = m[2]!.replace(/#.*$/, (c) => (c.includes('"') ? c : ""));
			const kv = /(\w+)\s*=\s*(?:"([^"]*)"|(\S+))/g;
			let consumed = rest;
			for (let k = kv.exec(rest); k; k = kv.exec(rest)) {
				consumed = consumed.replace(k[0], "");
				const key = k[1]!;
				const value = k[2] ?? k[3]!;
				if (key === "color") {
					if (!(TUBE_COLORS as readonly string[]).includes(value)) {
						return fail(`unknown color "${value}"; use one of ${TUBE_COLORS.join(", ")}`);
					}
					opts.color = value as TubeColor;
				} else if (key === "label") {
					if (value.length > TENSOR_DIAGRAM_LIMITS.axisLabel) {
						return fail(`axis label is ${value.length} characters (max ${TENSOR_DIAGRAM_LIMITS.axisLabel}); use desc= for the explanation`);
					}
					opts.label = value;
				} else if (key === "desc") opts.desc = value.slice(0, TENSOR_DIAGRAM_LIMITS.desc);
				else return fail(`unknown axis option "${key}"; use color=, label=, desc=`);
			}
			if (consumed.replace(/#.*$/, "").trim()) {
				return fail(`unexpected "${consumed.trim()}"; write options as key=value, e.g. color=blue label="d"`);
			}
			declareAxis(id, opts);
			return;
		}

		const tokens = tokenize(text);
		if (typeof tokens === "string") return fail(tokens);
		const eq = tokens.findIndex((t) => t.text === "=" && !t.quoted);
		if (eq < 1) return fail("expected `NAME = op …` or `axis …`");
		const lhs = tokens.slice(0, eq).map((t) => t.text);
		const opTok = tokens[eq + 1];
		if (!opTok) return fail("missing operation after `=`");
		const op = opTok.text;
		if (!OPS[op]) return fail(`unknown operation "${op}"; use one of ${Object.keys(OPS).join(", ")}`);
		for (const name of lhs) {
			if (!IDENT.test(name)) return fail(`"${name}" is not a valid name (an identifier of at most 16 characters)`);
			const prev = definedAt.get(name);
			if (prev !== undefined) return fail(`${name} is already defined on line ${prev}; use a new name`);
		}
		if (op !== "split" && lhs.length !== 1) return fail(`${op} produces one tensor; write \`Y = ${op} …\``);
		if (op === "split" && lhs.length < 2) return fail("split produces two or more tensors: `A B = split X on t`");

		// Split the argument tokens into: label (first quoted), positional words, `-> axes`, `over|on axes`.
		const args = tokens.slice(eq + 2);
		let label: string | undefined;
		const words: string[] = [];
		let arrow: string[] | undefined;
		let on: string[] | undefined;
		let mode: "pos" | "arrow" | "on" = "pos";
		for (const t of args) {
			if (t.quoted) {
				if (label !== undefined) return fail("only one quoted label is allowed");
				if (t.text.length > TENSOR_DIAGRAM_LIMITS.label) {
					return fail(`label is ${t.text.length} characters (max ${TENSOR_DIAGRAM_LIMITS.label}); shorten it and explain in the caption`);
				}
				label = t.text;
				continue;
			}
			if (t.text === "->") {
				if (arrow) return fail("`->` given twice");
				arrow = [];
				mode = "arrow";
				continue;
			}
			if (t.text === "over" || t.text === "on") {
				if (on) return fail(`\`${t.text}\` given twice`);
				on = [];
				mode = "on";
				continue;
			}
			if (t.text === "=") return fail("unexpected `=`");
			if (mode === "arrow") arrow!.push(t.text);
			else if (mode === "on") on!.push(t.text);
			else words.push(t.text);
		}

		const axesOf = (name: string): string[] | undefined => {
			const v = values[name];
			if (!v) {
				const known = Object.keys(values);
				fail(`${name} is not defined${known.length ? ` (defined so far: ${known.join(", ")})` : ""}`);
				return undefined;
			}
			return v.axes;
		};
		const checkAxisList = (list: string[], what: string): boolean => {
			if (new Set(list).size !== list.length) {
				fail(`${what} repeats an axis`);
				return false;
			}
			if (list.length > TENSOR_DIAGRAM_LIMITS.axesPerTensor) {
				fail(`${what} has more than ${TENSOR_DIAGRAM_LIMITS.axesPerTensor} axes`);
				return false;
			}
			for (const a of list) {
				if (!IDENT.test(a)) {
					fail(`"${a}" is not a valid axis id (an identifier of at most 16 characters)`);
					return false;
				}
				if (!axisById.has(a)) declareAxis(a);
			}
			return true;
		};
		const requireInputs = (min: number, max: number): string[][] | undefined => {
			if (words.length < min || words.length > max) {
				fail(
					max === min
						? `${op} takes ${min} input tensor${min === 1 ? "" : "s"}, got ${words.length}`
						: `${op} takes ${min}${max === Infinity ? " or more" : `–${max}`} input tensors, got ${words.length}`,
				);
				return undefined;
			}
			const all: string[][] = [];
			for (const w of words) {
				const a = axesOf(w);
				if (!a) return undefined;
				all.push(a);
			}
			return all;
		};
		const noArrow = () => {
			if (arrow) {
				fail(`${op} does not take \`-> axes\``);
				return false;
			}
			return true;
		};
		const noOn = () => {
			if (on) {
				fail(`${op} does not take \`over\`/\`on\``);
				return false;
			}
			return true;
		};
		const needOn = (ins: string[][], count: "one" | "some"): string[] | undefined => {
			if (!on || on.length === 0) {
				fail(`${op} needs \`${op === "reduce" ? "over" : "on"} <axis>\``);
				return undefined;
			}
			if (count === "one" && on.length !== 1) {
				fail(`${op} acts on exactly one axis`);
				return undefined;
			}
			for (const a of on) {
				for (const [i, inAxes] of ins.entries()) {
					if (!inAxes.includes(a)) {
						fail(`${words[i]} has no axis ${a} (its axes: ${inAxes.join(" ") || "none"})`);
						return undefined;
					}
				}
			}
			return on;
		};

		let outAxes: string[][] | undefined;
		let nodeLabel = "";
		let nodeOn: string[] = [];
		let kind: TensorOpKind = op === "softmax" ? "map" : (op as TensorOpKind);

		switch (op) {
			case "input": {
				if (label !== undefined || arrow || on) return fail("write inputs as `X = input b t d`");
				if (!checkAxisList(words, "input")) return;
				outAxes = [words];
				nodeLabel = lhs[0]!;
				break;
			}
			case "map":
			case "softmax": {
				if (!noArrow()) return;
				const ins = requireInputs(1, 1);
				if (!ins) return;
				if (op === "map" && !label) return fail('map needs a quoted label: `Y = map "ReLU" X`');
				if (on) {
					const o = needOn(ins, "one");
					if (!o) return;
					nodeOn = o;
				} else if (op === "softmax") {
					const inner = ins[0]!.at(-1);
					if (!inner) return fail("softmax needs a tensor with at least one axis");
					nodeOn = [inner];
				}
				nodeLabel = op === "softmax" ? (label ?? "σ") : label!;
				outAxes = [ins[0]!];
				break;
			}
			case "box": {
				if (!noOn()) return;
				if (!label) return fail('box needs a quoted label: `Y = box "W_Q" X`');
				const ins = requireInputs(1, Infinity);
				if (!ins) return;
				const out = arrow ?? ins[0]!;
				if (!checkAxisList(out, "output")) return;
				nodeLabel = label;
				outAxes = [out];
				break;
			}
			case "einsum": {
				if (!noOn()) return;
				const ins = requireInputs(1, Infinity);
				if (!ins) return;
				if (!arrow) return fail("einsum needs output axes: `Y = einsum A B -> b t s`");
				if (!checkAxisList(arrow, "output")) return;
				const union = [...new Set(ins.flat())];
				const extra = arrow.filter((a) => !union.includes(a));
				if (extra.length) return fail(`output axis ${extra.join(", ")} is not on any input (use repeat to broadcast)`);
				nodeOn = union.filter((a) => !arrow!.includes(a));
				nodeLabel = label ?? "×";
				outAxes = [arrow];
				break;
			}
			case "mul":
			case "add": {
				if (!noOn()) return;
				const ins = requireInputs(2, Infinity);
				if (!ins) return;
				const union = [...new Set(ins.flat())];
				const out = arrow ?? union;
				if (!checkAxisList(out, "output")) return;
				const missing = union.filter((a) => !out.includes(a));
				if (missing.length) return fail(`${op} keeps every axis; ${missing.join(", ")} missing from output (use einsum to contract)`);
				const extra = out.filter((a) => !union.includes(a));
				if (extra.length) return fail(`output axis ${extra.join(", ")} is not on any input`);
				nodeLabel = op === "mul" ? "×" : "+";
				outAxes = [out];
				break;
			}
			case "reduce": {
				if (!noArrow()) return;
				const alg = words.shift();
				if (alg === undefined && label === undefined) return fail("write `Y = reduce sum X over t`");
				if (label === undefined) {
					const known = REDUCE_LABELS[alg!];
					if (!known) {
						// `reduce X over t` without an algebra: treat the word as the input.
						if (values[alg!]) {
							words.unshift(alg!);
							nodeLabel = "Σ";
						} else return fail(`unknown reduction "${alg}"; use sum, mean, max, min, prod or a quoted label`);
					} else nodeLabel = known;
				} else {
					if (alg !== undefined) words.unshift(alg);
					nodeLabel = label;
				}
				const ins = requireInputs(1, 1);
				if (!ins) return;
				const o = needOn(ins, "some");
				if (!o) return;
				nodeOn = o;
				outAxes = [ins[0]!.filter((a) => !o.includes(a))];
				break;
			}
			case "repeat": {
				if (!noOn()) return;
				const ins = requireInputs(1, 1);
				if (!ins) return;
				if (!arrow) return fail("repeat needs output axes: `Y = repeat X -> n t d`");
				if (!checkAxisList(arrow, "output")) return;
				const lost = ins[0]!.filter((a) => !arrow!.includes(a));
				if (lost.length) return fail(`repeat must keep every input axis; missing ${lost.join(", ")}`);
				nodeOn = arrow.filter((a) => !ins[0]!.includes(a));
				if (!nodeOn.length) return fail("repeat adds no new axis; use rearrange to reorder");
				nodeLabel = label ?? "";
				outAxes = [arrow];
				break;
			}
			case "rearrange": {
				if (!noOn()) return;
				const ins = requireInputs(1, 1);
				if (!ins) return;
				if (!arrow) return fail("rearrange needs output axes: `Y = rearrange X -> d t`");
				if (!checkAxisList(arrow, "output")) return;
				nodeLabel = label ?? "";
				outAxes = [arrow];
				break;
			}
			case "cat": {
				if (!noArrow()) return;
				const ins = requireInputs(2, Infinity);
				if (!ins) return;
				const o = needOn(ins, "one");
				if (!o) return;
				const first = ins[0]!;
				for (const [i, a] of ins.entries()) {
					if (a.length !== first.length || a.some((x) => !first.includes(x))) {
						return fail(`cat inputs must have the same axes (${words[0]}: ${first.join(" ")}; ${words[i]}: ${a.join(" ")})`);
					}
				}
				nodeOn = o;
				nodeLabel = label ?? "";
				outAxes = [first];
				break;
			}
			case "split": {
				if (!noArrow()) return;
				const ins = requireInputs(1, 1);
				if (!ins) return;
				const o = needOn(ins, "one");
				if (!o) return;
				nodeOn = o;
				nodeLabel = label ?? "";
				outAxes = lhs.map(() => ins[0]!);
				break;
			}
			case "perm": {
				if (!noArrow()) return;
				const ins = requireInputs(1, 1);
				if (!ins) return;
				const o = needOn(ins, "one");
				if (!o) return;
				nodeOn = o;
				nodeLabel = label ?? "π";
				outAxes = [ins[0]!];
				break;
			}
		}
		if (!outAxes) return;
		if (nodes.length >= TENSOR_DIAGRAM_LIMITS.nodes) {
			return fail(`too many operations (max ${TENSOR_DIAGRAM_LIMITS.nodes}); split it into several diagrams`);
		}
		const nodeIndex = nodes.length;
		const inputs = kind === "input" ? [] : [...words];
		nodes.push({ line: lineNo, text, op: kind, inputs, outputs: lhs, label: nodeLabel, on: nodeOn });
		lhs.forEach((name, i) => {
			values[name] = { name, axes: outAxes![i]!, producer: nodeIndex };
			definedAt.set(name, lineNo);
		});
	});

	if (errors.length === 0 && nodes.length === 0) errors.push("the diagram is empty; start with `X = input b t d`");
	if (errors.length) return { errors };
	return { program: { axes, nodes, values }, errors };
}
