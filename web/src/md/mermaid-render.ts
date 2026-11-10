/** The app's ONE mermaid renderer: the in-chat block (md-blocks.tsx) renders
 * charts through this module — one config, unique render ids. Ported from
 * learnharness components/mermaid-render.ts, calling mermaid directly
 * (@streamdown/mermaid is not a kyoshi dependency). */

import mermaid from "mermaid";
import type { MermaidConfig } from "mermaid";

/** The chart's base font size (px) — mermaid sizes ALL text relative to
 *  this. Pinned explicitly so a mermaid default change can't silently
 *  shift rendering. */
export const MERMAID_FONT_SIZE = 16;

export const mermaidTheme: MermaidConfig = {
	fontFamily: "ui-sans-serif, system-ui, sans-serif",
	fontSize: MERMAID_FONT_SIZE,
	securityLevel: "strict",
	theme: "dark",
};

/** Kyoshi is dual-theme (html.dark), unlike learnharness's dark-only app:
 *  resolve the theme at render time from the document class. */
function themeConfig(): MermaidConfig {
	const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
	return { ...mermaidTheme, theme: dark ? "dark" : "default" };
}

/** Mermaid's only math delimiter is `$$…$$` (rendered with KaTeX, inline
 *  within the label). The teacher writes inline math as `$…$` everywhere
 *  else, so promote lone single-dollar pairs to mermaid's form; existing
 *  `$$…$$` spans are left untouched. Pure. */
export function normalizeMermaidMath(chart: string): string {
	return chart.replace(/(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g, (_, tex: string) => `$$${tex}$$`);
}

/** Render one chart source to an svg string. The id is unique per call —
 *  mermaid caches rendered ids, and a repeated id across charts/renders
 *  returns the stale svg. */
export async function renderMermaid(chart: string): Promise<string> {
	mermaid.initialize(themeConfig());
	const id = `ky-mermaid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
	const { svg } = await mermaid.render(id, normalizeMermaidMath(chart));
	return svg;
}
