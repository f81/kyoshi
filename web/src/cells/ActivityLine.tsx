/** Collapsible activity line shown above the first assistant cell of a
 * turn: `consulted N sources ▸` expanding to the tool labels; while the
 * turn runs with no streaming cell it reads `thinking…` with a dot. */
import { useState } from "react";
import type { Turn } from "@shared/types";

export function ActivityLine({ turn, thinking }: { turn: Turn; thinking: boolean }) {
	const [open, setOpen] = useState(false);
	const items = turn.activity;

	if (thinking) {
		return (
			<div className="activity-line text-mut">
				<span className="running-dot" /> thinking…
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
				consulted {items.length} source{items.length === 1 ? "" : "s"} {open ? "▾" : "▸"}
			</button>
			{open && (
				<ul className="activity-list">
					{items.map((a) => (
						<li key={a.toolCallId}>{a.label}</li>
					))}
				</ul>
			)}
		</div>
	);
}
