/** First screen of an empty notebook: what Kyoshi is, what it reads, and
 * starter requests that prefill the composer (rendered as `children`). */
import type { ReactNode } from "react";
import { BookOpen, FolderOpen, ListChecks, Map as MapIcon } from "lucide-react";

const STARTERS = [
	{
		icon: MapIcon,
		title: "Map the course",
		blurb: "What the materials cover and where to start.",
		text: "Give me an overview of what these course materials cover and suggest where to start.",
	},
	{
		icon: BookOpen,
		title: "Teach a topic",
		blurb: "A grounded lesson with worked examples.",
		text: "Teach me ",
	},
	{
		icon: ListChecks,
		title: "Quiz me",
		blurb: "A short practice set, graded inline.",
		text: "Give me a short practice set on the most recent lecture.",
	},
] as const;

export function EmptyState({
	courseName,
	sourceCount,
	onStarter,
	onBrowseSources,
	children,
}: {
	courseName: string;
	sourceCount: number | null;
	onStarter: (text: string) => void;
	onBrowseSources: () => void;
	children: ReactNode;
}) {
	return (
		<div className="empty chrome">
			<h1 className="empty-title">What do you want to learn{courseName ? ` in ${courseName}` : ""}?</h1>
			<p className="empty-lede">
				Kyoshi teaches from the files in this course folder. Lessons, worked examples and practice questions land
				here as a notebook you can scroll back through, outline, and ask follow-ups on.
			</p>
			{children}
			<div className="starters">
				{STARTERS.map(({ icon: Icon, title, blurb, text }) => (
					<button key={title} type="button" className="starter" onClick={() => onStarter(text)}>
						<Icon size={16} className="starter-icon" />
						<span className="starter-title">{title}</span>
						<span className="starter-text">{blurb}</span>
					</button>
				))}
			</div>
			<button type="button" className="empty-sources" onClick={onBrowseSources}>
				<FolderOpen size={14} />
				{sourceCount === null
					? "Browse workspace files"
					: sourceCount === 0
						? "No files found in this workspace"
						: `Reading from ${sourceCount} workspace file${sourceCount === 1 ? "" : "s"}`}
			</button>
		</div>
	);
}
