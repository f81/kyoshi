/** Tensor diagram: title label, the laid-out tube diagram, an axis legend and
 * the caption. The SVG shrinks to the column down to TENSOR_DIAGRAM_MIN_SCALE,
 * then scrolls horizontally with a fade on the clipped side. Source that fails
 * to parse (only possible for hand-edited notebooks; the host tool validates)
 * shows the errors and the source. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TensorCell } from "@shared/cells/tensor";
import { parseTensorDiagram } from "@shared/tensor-diagram";
import { Markdown } from "../../md/Markdown";
import { MentionText } from "../../components/SourceMentions";
import type { CellViewProps } from "../registry";
import { CellNumber } from "../CellNumber";
import { layoutTensorDiagram, splitSub, TENSOR_DIAGRAM_MIN_SCALE, type Prim } from "@shared/tensor-layout";
import "./tensor.css";

/** Single letters / Greek render as math italic; words (ReLU, W_Q's "W" aside) upright. */
const isMathy = (base: string) => base.length === 1 || /^[\u0370-\u03ff]+$/.test(base);

function Label({ text }: { text: string }) {
	const [base, sub] = splitSub(text);
	return (
		<>
			<tspan className={isMathy(base) ? "tensor-math" : "tensor-word"}>{base}</tspan>
			{sub && (
				<tspan className="tensor-sub" dy="3.5">
					{sub}
				</tspan>
			)}
		</>
	);
}

function renderPrim(p: Prim, i: number) {
	switch (p.t) {
		case "band":
			return <path key={i} d={p.d} className={`tensor-band tube-${p.color}`} />;
		case "rim":
			return <path key={i} d={p.d} className={`tensor-rim tube-${p.color}`} />;
		case "wire":
			return <path key={i} d={p.d} className="tensor-wire" />;
		case "box":
			return (
				<g key={i} className="tensor-glyph">
					<title>{p.title}</title>
					<rect x={p.x} y={p.y} width={p.w} height={p.h} rx={2.5} className="tensor-box" />
					<text x={p.x + p.w / 2} y={p.y + p.h / 2 + 4.5} textAnchor="middle">
						<Label text={p.label} />
					</text>
				</g>
			);
		case "circle":
			return (
				<g key={i} className="tensor-glyph">
					<title>{p.title}</title>
					<circle cx={p.cx} cy={p.cy} r={11} className="tensor-op" />
					<text x={p.cx} y={p.cy + 5} textAnchor="middle" className="tensor-sym">
						{p.label}
					</text>
				</g>
			);
		case "pent": {
			const { x, y, w, h } = p;
			const tip = Math.min(8, w / 3);
			return (
				<g key={i} className="tensor-glyph">
					<title>{p.title}</title>
					<path d={`M${x},${y} H${x + w - tip} L${x + w},${y + h / 2} L${x + w - tip},${y + h} H${x} Z`} className="tensor-box" />
					<text x={x + (w - tip) / 2 + 1} y={y + h / 2 + 4.5} textAnchor="middle" className="tensor-sym">
						{p.label}
					</text>
				</g>
			);
		}
		case "tag": {
			const { x, y, w, h } = p;
			return (
				<g key={i} className="tensor-glyph">
					<title>{p.title}</title>
					<path d={`M${x + 7},${y} H${x + w} V${y + h} H${x + 7} L${x},${y + h / 2} Z`} className="tensor-tag" />
					<text x={x + 7 + (w - 7) / 2} y={y + h / 2 + 4.5} textAnchor="middle">
						<Label text={p.label} />
					</text>
				</g>
			);
		}
		case "dot":
			return <circle key={i} cx={p.cx} cy={p.cy} r={p.tone === "perm" ? 3 : 3.2} className={`tensor-dot tensor-dot-${p.tone}`} />;
		case "dash":
			return <line key={i} x1={p.x} x2={p.x} y1={p.y1} y2={p.y2} className="tensor-dash" />;
		case "text":
			return (
				<text key={i} x={p.x} y={p.y} textAnchor={p.anchor} className={`tensor-text-${p.tone}`}>
					<Label text={p.text} />
				</text>
			);
		case "axes":
			return (
				<text key={i} x={p.x} y={p.y} textAnchor={p.anchor} className="tensor-axes">
					{p.axes.map((a, k) => {
						const [base, sub] = splitSub(a.label);
						return (
							<tspan key={k} className={`tube-${a.color}`}>
								{k > 0 && <tspan dy={splitSub(p.axes[k - 1]!.label)[1] ? -3 : 0}>,</tspan>}
								<tspan className={isMathy(base) ? "tensor-math" : "tensor-word"}>{base}</tspan>
								{sub && (
									<tspan className="tensor-sub" dy="3">
										{sub}
									</tspan>
								)}
							</tspan>
						);
					})}
				</text>
			);
	}
}

export function TensorView({ cell, number }: CellViewProps<TensorCell>) {
	const parsed = useMemo(() => parseTensorDiagram(cell.source), [cell.source]);
	const scene = useMemo(() => (parsed.program ? layoutTensorDiagram(parsed.program) : null), [parsed]);
	const usedAxes = useMemo(() => {
		if (!parsed.program) return [];
		const used = new Set(Object.values(parsed.program.values).flatMap((v) => v.axes));
		return parsed.program.axes.filter((a) => used.has(a.id));
	}, [parsed]);

	// Which edges have hidden content (diagram wider than the column at minimum scale).
	const scrollRef = useRef<HTMLDivElement>(null);
	const [overflow, setOverflow] = useState({ left: false, right: false });
	const measure = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		const left = el.scrollLeft > 1;
		const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
		setOverflow((o) => (o.left === left && o.right === right ? o : { left, right }));
	}, []);
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [measure, scene]);

	return (
		<figure className="tensor-cell">
			<div className="section-label">
				<CellNumber number={number} />
				Diagram · <MentionText>{cell.title}</MentionText>
			</div>
			{scene ? (
				<>
					<div
						ref={scrollRef}
						className="tensor-scroll"
						data-more-left={overflow.left || undefined}
						data-more-right={overflow.right || undefined}
						onScroll={measure}
					>
						<svg
							className="tensor-svg"
							style={{
								maxWidth: scene.width,
								minWidth: scene.width * TENSOR_DIAGRAM_MIN_SCALE,
								aspectRatio: `${scene.width} / ${scene.height}`,
							}}
							viewBox={`0 0 ${scene.width} ${scene.height}`}
							role="img"
							aria-label={cell.title}
						>
							{scene.prims.map(renderPrim)}
						</svg>
					</div>
					{usedAxes.length > 0 && (
						<ul className="tensor-legend">
							{usedAxes.map((a) => {
								const [base, sub] = splitSub(a.label);
								return (
									<li key={a.id}>
										<span className={`tensor-swatch tube-${a.color}`} />
										<span className={isMathy(base) ? "tensor-math" : "tensor-word"}>{base}</span>
										{sub && <sub>{sub}</sub>}
										{a.desc && <span className="tensor-legend-desc">{a.desc}</span>}
									</li>
								);
							})}
						</ul>
					)}
				</>
			) : (
				<div className="tensor-error">
					<div>Diagram source has errors:</div>
					<ul>
						{parsed.errors.map((e, i) => (
							<li key={i}>{e}</li>
						))}
					</ul>
					<pre>{cell.source}</pre>
				</div>
			)}
			{cell.caption && (
				<figcaption className="tensor-caption prose-k">
					<Markdown>{cell.caption}</Markdown>
				</figcaption>
			)}
		</figure>
	);
}
