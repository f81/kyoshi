/** A thread: cells with `parentId === root.id`, rendered under the root in
 * a container indented 1.5rem with a 1px --timeline-line left border. Same
 * cell components, no gutter numbers; footer "Reply in thread" button. */
import type { Cell, Turn } from "@shared/types";
import { CellContent } from "./CellFrame";
import { ActivityLine } from "./ActivityLine";
import { useNotebookActions } from "../actions";
import type { AskAnchor } from "../ask";

export function Thread({
	root,
	cells,
	turns,
	firstAssistantOfTurn,
	pendingTurn,
}: {
	root: Cell;
	/** Thread cells in array order (parentId === root.id). */
	cells: Cell[];
	turns: Record<string, Turn>;
	/** First assistant (non-prompt) cell id of each turn. */
	firstAssistantOfTurn: Map<string, string>;
	/** A running turn in this thread that has produced no assistant cell yet. */
	pendingTurn?: Turn;
}) {
	const { setAnchor } = useNotebookActions();
	const reply = () => setAnchor({ parentId: root.id } satisfies AskAnchor);

	return (
		<div className="thread">
			{cells.map((cell) => {
				const turn = turns[cell.turnId];
				const isFirstAssistant = firstAssistantOfTurn.get(cell.turnId) === cell.id;
				const thinking = turn?.status === "running" && !cells.some((c) => c.kind === "content" && c.status === "streaming");
				return (
					<div key={cell.id} className={`thread-cell thread-cell-${cell.kind}`}>
						{turn && isFirstAssistant && <ActivityLine turn={turn} thinking={thinking} />}
						<CellContent cell={cell} turnError={turn?.status === "error" ? turn.error : undefined} />
					</div>
				);
			})}
			{pendingTurn && <ActivityLine turn={pendingTurn} thinking />}
			<div className="thread-footer">
				<button type="button" className="ghost-btn" onClick={reply}>
					Reply in thread
				</button>
			</div>
		</div>
	);
}
