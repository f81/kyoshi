/** Fixed 4rem top bar over the portfolio .nav/.nav-fade gradient mask:
 * workspace name as an uppercase section label on the left, hamburger
 * (below 1024px) and the theme toggle on the right. */
import { useState } from "react";
import { Menu, Moon, Sun } from "lucide-react";

function ThemeToggle() {
	const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
	const toggle = () => {
		const next = !dark;
		setDark(next);
		document.documentElement.classList.toggle("dark", next);
		localStorage.setItem("theme", next ? "dark" : "light");
	};
	return (
		<button type="button" className="theme-btn" onClick={toggle} aria-label="Toggle theme">
			{dark ? <Sun size={17} /> : <Moon size={17} />}
		</button>
	);
}

export function TopBar({
	name,
	onToggleRail,
}: {
	name: string;
	onToggleRail: () => void;
}) {
	return (
		<header className="nav chrome">
			<div className="nav-fade" aria-hidden="true" />
			<div className="nav-inner-k">
				<div className="flex items-center gap-3">
					<button
						type="button"
						className="rail-burger"
						aria-label="Toggle sidebar"
						onClick={onToggleRail}
					>
						<Menu size={17} />
					</button>
					<div className="section-label">{name}</div>
				</div>
				<div className="flex items-center gap-2">
					<ThemeToggle />
				</div>
			</div>
		</header>
	);
}
