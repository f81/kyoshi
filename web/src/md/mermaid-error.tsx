/**
 * Fallback for mermaid diagrams that fail to parse. Ported from learnharness
 * components/mermaid-error.tsx with the app-only Button/cn imports replaced
 * by plain elements — the error, the source in a details block (so a broken
 * diagram doesn't flood the transcript), and a retry.
 */
import type { MermaidErrorComponentProps } from "streamdown";

export const MermaidError = ({
	chart,
	error,
	retry,
	className,
}: MermaidErrorComponentProps & { className?: string }) => (
	<div
		className={"my-4 rounded-xl border border-red-500/40 bg-red-500/5 p-4" + (className ? ` ${className}` : "")}
		data-streamdown="mermaid-error"
	>
		<p className="text-sm font-medium text-red-500">
			Diagram failed to render
		</p>
		<p className="mt-1 font-mono text-xs break-words text-[var(--mut)]">
			{error}
		</p>
		<details className="mt-3">
			<summary className="cursor-pointer text-xs text-[var(--mut)]">
				Show diagram source
			</summary>
			<pre className="mt-2 overflow-x-auto rounded-lg bg-[var(--hover-fill)] p-3 font-mono text-xs text-[var(--foreground)]">
				{chart}
			</pre>
		</details>
		<button
			type="button"
			className="mt-3 rounded-md border border-[var(--card-border)] px-2.5 py-1 text-xs hover:bg-[var(--hover-fill)]"
			onClick={retry}
		>
			Retry
		</button>
	</div>
);
