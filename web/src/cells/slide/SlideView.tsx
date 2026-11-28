/** A deck slide: a "Slide" label, the title, and the body as notebook prose.
 * The deck stage shows one at a time; a notebook-style render (search offscreen
 * copies, revision diffs) shows the same block. */
import type { SlideCell } from "@shared/cells/slide";
import { Markdown } from "../../md/Markdown";
import type { CellViewProps } from "../registry";
import { CellNumber } from "../CellNumber";
import "./slide.css";

export function SlideView({ cell, number }: CellViewProps<SlideCell>) {
	return (
		<div className="slide-cell">
			<div className="section-label"><CellNumber number={number} />Slide</div>
			<h2 className="slide-title">{cell.title}</h2>
			<div className="prose-k slide-body">
				<Markdown>{cell.body}</Markdown>
			</div>
		</div>
	);
}
