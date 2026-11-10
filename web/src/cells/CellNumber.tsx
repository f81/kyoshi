/** The `[n]` chip of a top-level cell, floated to the top-right inside the
 * cell's own box (its label row, or the first line of prose). Kinds render it
 * as the first child of their header so it never sits outside the column. */
export function CellNumber({ number }: { number?: number }) {
	return number === undefined ? null : <span className="cell-number">[{number}]</span>;
}
