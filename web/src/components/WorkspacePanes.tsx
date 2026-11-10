import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

function usePaneSize(key: string, fallback: number) {
	const [size, setSize] = useState(() => {
		try {
			const saved = Number(localStorage.getItem(key));
			return Number.isFinite(saved) && saved > 0 ? saved : fallback;
		} catch { return fallback; }
	});
	return [size, (next: number) => {
		setSize(next);
		try { localStorage.setItem(key, String(next)); } catch { /* Storage may be disabled. */ }
	}] as const;
}

function PaneDivider({ label, controls, horizontal = false, trailing = false, value, min, max, reset, onChange, onDrag }: {
	label: string;
	controls: string;
	horizontal?: boolean;
	trailing?: boolean;
	value: number;
	min: number;
	max: number;
	reset: number;
	onChange: (value: number) => void;
	onDrag: (dragging: boolean) => void;
}) {
	const drag = useRef<{ position: number; value: number } | null>(null);
	useLayoutEffect(() => () => onDrag(false), [onDrag]);
	const update = (next: number) => onChange(Math.round(Math.max(min, Math.min(max, next))));
	const sign = trailing ? -1 : 1;
	return <div
		className={`pane-divider ${horizontal ? "pane-divider-horizontal" : "pane-divider-vertical"} ${trailing ? "pane-divider-leading" : "pane-divider-trailing"}`}
		role="separator" tabIndex={0} aria-label={label} aria-controls={controls}
		aria-orientation={horizontal ? "horizontal" : "vertical"}
		aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(value)}
		title="Drag to resize; arrow keys to adjust; double-click to reset"
		onPointerDown={(event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			event.currentTarget.focus();
			event.currentTarget.setPointerCapture(event.pointerId);
			drag.current = { position: horizontal ? event.clientY : event.clientX, value };
			onDrag(true);
		}}
		onPointerMove={(event) => {
			if (drag.current) update(drag.current.value + sign * ((horizontal ? event.clientY : event.clientX) - drag.current.position));
		}}
		onPointerUp={(event) => {
			drag.current = null;
			onDrag(false);
			if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
		}}
		onLostPointerCapture={() => { drag.current = null; onDrag(false); }}
		onKeyDown={(event) => {
			const decrease = horizontal ? "ArrowUp" : "ArrowLeft";
			const increase = horizontal ? "ArrowDown" : "ArrowRight";
			const next = event.key === decrease ? value - sign * 32 : event.key === increase ? value + sign * 32 : event.key === "Home" ? min : event.key === "End" ? max : null;
			if (next !== null) { event.preventDefault(); update(next); }
		}}
		onDoubleClick={() => update(reset)}
	/>;
}

/** One bounded workspace: splitters redistribute space, never cover another pane. */
export function WorkspacePanes({ navigation, navigationCollapsed, preview, children }: { navigation: ReactNode; navigationCollapsed: boolean; preview: ReactNode | null; children: ReactNode }) {
	const root = useRef<HTMLDivElement>(null);
	const [bounds, setBounds] = useState({ width: window.innerWidth, height: window.innerHeight });
	const [navigationWidth, setNavigationWidth] = usePaneSize("kyoshi.navigation-width", 264);
	const [previewWidth, setPreviewWidth] = usePaneSize("kyoshi.source-width", 480);
	const [previewHeight, setPreviewHeight] = usePaneSize("kyoshi.preview-height", 360);
	const [dragging, setDragging] = useState(false);
	useLayoutEffect(() => {
		const element = root.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => setBounds({ width: entry.contentRect.width, height: entry.contentRect.height }));
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	const stacked = bounds.width < 800;
	const navigationDocked = bounds.width >= 1024;
	const navigationVisible = navigationDocked && !navigationCollapsed;
	const navigationMax = Math.min(360, bounds.width - 360 - (preview ? 280 : 0));
	const navigationExpanded = Math.max(200, Math.min(navigationMax, navigationWidth));
	const navigationSize = navigationVisible ? navigationExpanded : 0;
	const previewMax = stacked ? bounds.height - Math.min(240, bounds.height * 0.45) : bounds.width - navigationSize - 360;
	const previewMin = stacked ? Math.min(180, bounds.height * 0.4) : 280;
	const previewSize = Math.max(previewMin, Math.min(previewMax, stacked ? previewHeight : previewWidth));
	const style = {
		"--navigation-width": `${navigationSize}px`,
		"--navigation-expanded-width": `${navigationExpanded}px`,
		"--preview-size": `${previewSize}px`,
	} as CSSProperties;
	return <div ref={root} className={`workspace-panes${preview ? " workspace-with-preview" : ""}${dragging ? " panes-resizing" : ""}${navigationDocked && navigationCollapsed ? " navigation-collapsed" : ""}`} style={style}>
		<div className="navigation-pane" id="navigation-pane" inert={navigationDocked && navigationCollapsed}>
			{navigation}
			{navigationVisible && <PaneDivider label="Resize navigation pane" controls="navigation-pane" value={navigationSize} min={200} max={navigationMax} reset={264} onChange={setNavigationWidth} onDrag={setDragging} />}
		</div>
		<div className="notebook-pane" id="notebook-pane">{children}</div>
		{preview && <div className="preview-pane" id="preview-pane">
			<PaneDivider key={stacked ? "stacked" : "side"} label="Resize file preview" controls="preview-pane" horizontal={stacked} trailing value={previewSize} min={previewMin} max={previewMax} reset={stacked ? 360 : 480} onChange={stacked ? setPreviewHeight : setPreviewWidth} onDrag={setDragging} />
			{preview}
		</div>}
	</div>;
}
