/** Collapsible activity line shown above the first assistant cell of a
 * turn: `Consulted N sources ▸` expanding to the tool labels; while the
 * turn runs with no streaming cell it reads `Thinking…` with a dot and the
 * latest tool label. App also renders it alone as the pending row of a
 * turn that has produced no cell yet. */
import { useState } from "react";
import type { Turn } from "@shared/types";
import { MentionText } from "../components/SourceMentions";

export function ActivityLine({ turn, thinking }: { turn: Turn; thinking: boolean }) {
	const [open, setOpen] = useState(false);
	const items = turn.activity;

	if (thinking) {
		const latest = items.at(-1);
		return (
			<div className="activity-line activity-thinking" role="status">
				<span className="running-dot" />
				<span>Thinking…</span>
				{latest && (
					<span className="activity-latest">
						<MentionText>{latest.label}</MentionText>
					</span>
				)}
			</div>
		);
	}
	if (items.length === 0) return null;
	return (
		<div className="activity-line">
			<button
				type="button"
				className="activity-toggle"
				onClick={() => setOpen((v) => !v)}
			>
				Consulted {items.length} source{items.length === 1 ? "" : "s"} {open ? "▾" : "▸"}
			</button>
			{open && (
				<ul className="activity-list">
					{items.map((a) => (
						<li key={a.toolCallId}>
							<MentionText>{a.label}</MentionText>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
