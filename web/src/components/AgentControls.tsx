/** Composer toolbar for the notebook's workspace agent (any ACP agent): the
 * live model (click to switch, searchable over the agent's catalog), the
 * thinking effort the model accepts, the fast service tier, and context
 * usage. Capabilities the agent does not advertise stay hidden. Changes apply
 * to the live session and persist as notebook overrides; "Use as workspace
 * default" promotes the current model and effort to .kyoshi/config.json. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, ChevronDown, Zap } from "lucide-react";
import type { AgentModel, AgentModelRef, AgentStatus } from "@shared/types";
import { listModels, patchAgent, saveAgentDefault } from "../api";

const MAX_LISTED = 80;

function errorText(err: unknown): string {
	if (err && typeof err === "object" && "status" in err && err.status === 409) {
		return "Kyoshi is still answering. Try again after this reply.";
	}
	if (err && typeof err === "object" && "error" in err && typeof err.error === "string") return err.error;
	return "Something went wrong.";
}

function ModelMenu({
	notebookId,
	agent,
	onPick,
	onSaveDefault,
	onClose,
}: {
	notebookId: string;
	agent: AgentStatus;
	onPick: (model: AgentModelRef) => void;
	onSaveDefault: () => void;
	onClose: () => void;
}) {
	const [models, setModels] = useState<AgentModel[] | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const rootRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		let alive = true;
		listModels(notebookId).then(
			(r) => alive && setModels(r.models),
			(err) => alive && setLoadError(errorText(err)),
		);
		return () => {
			alive = false;
		};
	}, [notebookId]);

	useEffect(() => {
		const onDown = (e: PointerEvent) => {
			if (!rootRef.current?.parentElement?.contains(e.target as Node)) onClose();
		};
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		document.addEventListener("pointerdown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [onClose]);

	const matches = useMemo(() => {
		if (!models) return [];
		const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
		return models.filter((m) => {
			const hay = `${m.name} ${m.provider}/${m.id}`.toLowerCase();
			return terms.every((t) => hay.includes(t));
		});
	}, [models, query]);

	const shown = matches.slice(0, MAX_LISTED);
	const activeIdx = shown.length ? Math.min(active, shown.length - 1) : 0;

	useEffect(() => {
		setActive(0);
	}, [query, models]);

	useEffect(() => {
		listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
	}, [active, shown.length]);

	const onSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			if (shown.length) setActive((a) => (Math.min(a, shown.length - 1) + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
		} else if (e.key === "Home" || e.key === "End") {
			e.preventDefault();
			if (shown.length) setActive(e.key === "Home" ? 0 : shown.length - 1);
		} else if (e.key === "Enter") {
			const m = shown[activeIdx];
			if (m) {
				e.preventDefault();
				onPick({ provider: m.provider, id: m.id });
			}
		}
	};

	const live = agent.model;
	const liveRef = live ? `${live.provider}/${live.id}` : null;
	const isDefault = liveRef === agent.defaults.model && (agent.thinking ?? "off") === agent.defaults.thinking;

	return (
		<div className="agent-menu" ref={rootRef} role="dialog" aria-label="Choose model">
			<input
				className="agent-menu-search"
				autoFocus
				placeholder="Search models…"
				role="combobox"
				aria-controls="agent-menu-listbox"
				aria-expanded
				aria-activedescendant={shown.length ? `agent-menu-option-${activeIdx}` : undefined}
				value={query}
				onChange={(e) => setQuery(e.target.value)}
				onKeyDown={onSearchKeyDown}
			/>
			<div className="agent-menu-list" id="agent-menu-listbox" role="listbox" ref={listRef}>
				{loadError && <div className="agent-menu-empty">{loadError}</div>}
				{!loadError && !models && <div className="agent-menu-empty">Loading models…</div>}
				{models && matches.length === 0 && <div className="agent-menu-empty">No matching models</div>}
				{shown.map((m, i) => {
					const selected = live?.provider === m.provider && live.id === m.id;
					return (
						<button
							key={`${m.provider}/${m.id}`}
							id={`agent-menu-option-${i}`}
							type="button"
							role="option"
							aria-selected={selected}
							data-active={i === activeIdx}
							className={`agent-menu-item ${selected ? "agent-menu-item-selected" : ""} ${i === activeIdx ? "agent-menu-item-active" : ""}`}
							onClick={() => onPick({ provider: m.provider, id: m.id })}
							onMouseEnter={() => setActive(i)}
						>
							<span className="agent-menu-name">{m.name}</span>
							<span className="agent-menu-ref">
								{m.provider}/{m.id}
							</span>
							{selected && <Check size={13} className="agent-menu-check" />}
						</button>
					);
				})}
				{matches.length > MAX_LISTED && (
					<div className="agent-menu-empty">{matches.length - MAX_LISTED} more — refine the search</div>
				)}
			</div>
			<div className="agent-menu-footer">
				<span className="agent-menu-default" title="Workspace default from .kyoshi/config.json">
					Default: {agent.defaults.model ?? "agent default"} · {agent.defaults.thinking}
				</span>
				<button type="button" className="ghost-btn" disabled={isDefault || !live} onClick={onSaveDefault}>
					{isDefault ? "Is workspace default" : "Use as workspace default"}
				</button>
			</div>
		</div>
	);
}

export function AgentControls({
	notebookId,
	agent,
	loadError,
	running,
	onAgent,
}: {
	notebookId: string;
	agent: AgentStatus | null;
	loadError: string | null;
	running: boolean;
	onAgent: (agent: AgentStatus) => void;
}) {
	const [menuOpen, setMenuOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const apply = async (run: () => Promise<AgentStatus>) => {
		setSaving(true);
		setError(null);
		try {
			onAgent(await run());
		} catch (err) {
			setError(errorText(err));
		} finally {
			setSaving(false);
		}
	};

	if (!agent) {
		return (
			<div className="agent-controls">
				<span className="agent-status" role="status">
					{loadError ? `Agent unavailable: ${loadError}` : "Starting agent…"}
				</span>
			</div>
		);
	}

	const locked = running || saving;
	const lockedTitle = running ? "Can change once this reply finishes." : undefined;
	// Agents that do not advertise a capability omit that control entirely;
	// absent capabilities mean "not reported", so keep the controls visible.
	const capabilities = agent.capabilities;
	const showModels = capabilities?.models !== false;
	const showThinking = capabilities?.thinking !== false;
	const showFast = capabilities?.fast !== false;
	const efforts = showThinking ? agent.thinkingLevels : [];
	const context = agent.context;

	return (
		<div className="agent-controls">
			{showModels && (
				<div className="agent-model">
					<button
						type="button"
						className="agent-chip"
						aria-haspopup="dialog"
						aria-expanded={menuOpen}
						disabled={locked}
						title={lockedTitle ?? (agent.model ? `${agent.model.provider}/${agent.model.id}` : "No model")}
						onClick={() => setMenuOpen((v) => !v)}
					>
						<span className="agent-chip-label">{agent.model?.name ?? "No model"}</span>
						<ChevronDown size={13} />
					</button>
					{menuOpen && (
						<ModelMenu
							notebookId={notebookId}
							agent={agent}
							onClose={() => setMenuOpen(false)}
							onPick={(model) => {
								setMenuOpen(false);
								void apply(() => patchAgent(notebookId, { model }));
							}}
							onSaveDefault={() => {
								setMenuOpen(false);
								void apply(() => saveAgentDefault(notebookId));
							}}
						/>
					)}
				</div>
			)}
			{efforts.length > 1 && (
				<label className="agent-effort" title={lockedTitle ?? "Thinking effort"}>
					<span className="sr-only">Thinking effort</span>
					<select
						value={agent.thinking ?? "off"}
						disabled={locked}
						onChange={(e) => void apply(() => patchAgent(notebookId, { thinking: e.target.value }))}
					>
						{efforts.map((level) => (
							<option key={level} value={level}>
								{level === "off" ? "No thinking" : `${level} effort`}
							</option>
						))}
					</select>
				</label>
			)}
			{showFast && (
				<button
					type="button"
					className={`agent-chip agent-fast ${agent.fast.active ? "agent-fast-on" : ""}`}
					aria-pressed={agent.fast.enabled}
					disabled={locked}
					title={lockedTitle ?? (agent.fast.active ? "Fast tier on" : "Fast tier off (only some models offer it)")}
					onClick={() => void apply(() => patchAgent(notebookId, { fast: !agent.fast.enabled }))}
				>
					<Zap size={12} fill={agent.fast.active ? "currentColor" : "none"} />
					<span>Fast</span>
				</button>
			)}
			{context && (
				<span className="agent-status" title={`${context.tokens.toLocaleString()} of ${context.window.toLocaleString()} tokens`}>
					{context.percent < 1 ? "<1" : Math.round(context.percent)}% context
				</span>
			)}
			{saving && (
				<span className="agent-status" role="status">
					Saving…
				</span>
			)}
			{error && (
				<span className="agent-error" role="alert">
					{error}
				</span>
			)}
		</div>
	);
}
