/** Workspace-wide agent settings: the ACP agent Kyoshi starts for every
 * notebook. Pick one from Kyoshi's agent list (agents whose CLI isn't on PATH
 * show as not installed; Kyoshi never installs them) or enter any ACP command.
 * Reachable from the header even when the selected notebook's agent is
 * unavailable, and opened automatically while the workspace has no agent.
 * Saving applies without reloading the page; the caller refreshes the selected
 * notebook's agent status. Also holds browser-local display preferences
 * (hiding the notebook title from the header, for screens others can see). */
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import {
	AGENT_COMMAND_MAX_LENGTH,
	AGENT_COMMAND_HELP,
	type RegistryAgent,
	type WorkspaceSettings as WorkspaceSettingsData,
} from "@shared/workspace-agent";
import { getWorkspaceSettings, listRegistryAgents, patchWorkspaceSettings } from "../api";
import "./workspace-settings.css";

function errorText(err: unknown): string {
	if (err && typeof err === "object" && "status" in err && err.status === 409) {
		return "Kyoshi is still answering. Finish or stop that reply, then try again.";
	}
	if (err && typeof err === "object" && "error" in err && typeof err.error === "string" && err.error) {
		return err.error;
	}
	return "Couldn’t reach Kyoshi. Is kyoshi serve still running?";
}

function badge(agent: RegistryAgent, current: boolean): { text: string; tone: "current" | "ready" | "off" } {
	if (current) return { text: "Current", tone: "current" };
	if (agent.command) return { text: "Ready", tone: "ready" };
	const text = agent.missing ? "Not installed" : agent.distribution === "manual" ? "No command yet" : "Unavailable";
	return { text, tone: "off" };
}

export function WorkspaceSettings({
	onClose,
	onSaved,
	showTitle,
	onShowTitle,
}: {
	onClose: () => void;
	onSaved: () => void;
	showTitle: boolean;
	onShowTitle: (show: boolean) => void;
}) {
	const [settings, setSettings] = useState<WorkspaceSettingsData | null>(null);
	const [draft, setDraft] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [loading, setLoading] = useState(true);
	const [agents, setAgents] = useState<RegistryAgent[] | null>(null);
	const [registryError, setRegistryError] = useState<string | null>(null);
	const [registryAttempt, setRegistryAttempt] = useState(0);
	const [query, setQuery] = useState("");
	/** What is being saved: a listed agent's name, or "command" for the custom field. */
	const [saving, setSaving] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		let alive = true;
		setLoading(true);
		setError(null);
		getWorkspaceSettings().then(
			(next) => {
				if (!alive) return;
				setSettings(next);
				setDraft(next.agentCommand ?? "");
				setLoading(false);
			},
			(err) => {
				if (!alive) return;
				setError(errorText(err));
				setLoading(false);
			},
		);
		return () => {
			alive = false;
		};
	}, [attempt]);

	useEffect(() => {
		let alive = true;
		setRegistryError(null);
		listRegistryAgents().then(
			(next) => {
				if (alive) setAgents(next.agents);
			},
			(err) => {
				if (alive) setRegistryError(errorText(err));
			},
		);
		return () => {
			alive = false;
		};
	}, [registryAttempt]);

	// Focus starts inside the dialog and returns to the header trigger it was
	// opened from, so the underlying app never keeps keyboard focus.
	useEffect(() => {
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		panelRef.current?.focus({ preventScroll: true });
		return () => {
			// Safari does not focus buttons on click, so fall back to the
			// header trigger when focus was on the body.
			if (previous && previous !== document.body && previous.isConnected) previous.focus({ preventScroll: true });
			else document.getElementById("workspace-settings-trigger")?.focus({ preventScroll: true });
		};
	}, []);

	useEffect(() => {
		if (loading) return;
		if (settings) searchRef.current?.focus();
		else panelRef.current?.focus();
	}, [loading, settings]);

	useEffect(() => {
		const focusableIn = (panel: HTMLElement): HTMLElement[] => {
			const selector =
				'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
			return [...panel.querySelectorAll<HTMLElement>(selector)].filter(
				(element) => element.getClientRects().length > 0,
			);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				if (!saving) onClose();
				return;
			}
			if (event.key !== "Tab") return;
			const panel = panelRef.current;
			if (!panel) return;
			const focusable = focusableIn(panel);
			if (focusable.length === 0) {
				event.preventDefault();
				panel.focus();
				return;
			}
			const first = focusable[0]!;
			const last = focusable[focusable.length - 1]!;
			const active = document.activeElement;
			const inside = active instanceof Node && active !== panel && panel.contains(active);
			if (event.shiftKey) {
				if (!inside || active === first) {
					event.preventDefault();
					last.focus();
				}
			} else if (!inside || active === last) {
				event.preventDefault();
				first.focus();
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [onClose, saving]);

	// Agents that run here come first, then the rest.
	const shown = useMemo(() => {
		const q = query.trim().toLowerCase();
		const rank = (agent: RegistryAgent) => (agent.command ? 0 : 1);
		return agents
			?.filter((agent) => !q || `${agent.name} ${agent.id} ${agent.description} ${agent.command ?? ""}`.toLowerCase().includes(q))
			.sort((a, b) => rank(a) - rank(b));
	}, [agents, query]);

	const command = draft.trim();
	const canSave = settings !== null && saving === null && command.length > 0 && command !== settings.agentCommand;

	const apply = (choice: { agentCommand: string } | { agentId: string }, label: string, done: string) => {
		setSaving(label);
		setError(null);
		setStatus(null);
		patchWorkspaceSettings(choice)
			.then((next) => {
				setSettings(next);
				setDraft(next.agentCommand ?? "");
				setStatus(done);
				onSaved();
			})
			.catch((err) => setError(errorText(err)))
			.finally(() => setSaving(null));
	};

	const save = (event: FormEvent) => {
		event.preventDefault();
		if (canSave) apply({ agentCommand: command }, "command", "Saved. Notebooks use the new command for their next reply.");
	};

	return (
		<div
			className="settings-backdrop"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget && !saving) onClose();
			}}
		>
			<div
				ref={panelRef}
				className="settings-panel"
				role="dialog"
				aria-modal="true"
				aria-labelledby="workspace-settings-title"
				tabIndex={-1}
			>
				<div className="settings-head">
					<h2 className="settings-title" id="workspace-settings-title">
						Workspace agent
					</h2>
					<button
						type="button"
						className="icon-btn settings-close"
						aria-label="Close workspace settings"
						title="Close"
						disabled={saving !== null}
						onClick={onClose}
					>
						<X size={16} />
					</button>
				</div>
				<p className="settings-desc">
					Kyoshi teaches through a coding agent that speaks the Agent Client Protocol (ACP), started once per notebook.
					<span className="settings-scope">Applies to every notebook in this workspace.</span>
				</p>
				{loading ? (
					<p className="settings-message" role="status">
						Loading…
					</p>
				) : settings === null ? (
					<>
						<p className="settings-message settings-error" role="alert">
							{error}
						</p>
						<div className="settings-actions">
							<button type="button" className="ghost-btn" onClick={() => setAttempt((n) => n + 1)}>
								Try again
							</button>
						</div>
					</>
				) : (
					<>
						<div className="settings-current">
							<span className="settings-label">Current agent</span>
							{settings.agentCommand ? (
								<code className="settings-command">{settings.agentCommand}</code>
							) : (
								<span className="settings-none">None yet. Choose one below to start learning.</span>
							)}
						</div>
						<section className="settings-field" aria-labelledby="agent-registry-label">
							<span className="settings-label" id="agent-registry-label">
								Agents
							</span>
							<input
								ref={searchRef}
								className="settings-input settings-search"
								type="search"
								value={query}
								placeholder="Search agents"
								aria-label="Search agents"
								spellCheck={false}
								autoComplete="off"
								disabled={saving !== null}
								onChange={(event) => setQuery(event.target.value)}
							/>
							{registryError ? (
								<div className="agent-registry-state">
									<p className="settings-message settings-error" role="alert">
										{registryError}
									</p>
									<button type="button" className="ghost-btn" onClick={() => setRegistryAttempt((n) => n + 1)}>
										Try again
									</button>
								</div>
							) : !shown ? (
								<p className="settings-message agent-registry-state" role="status">
									Loading agents…
								</p>
							) : shown.length === 0 ? (
								<p className="settings-message agent-registry-state">No matching agents.</p>
							) : (
								<ul className="agent-registry" aria-label="Agents">
									{shown.map((agent) => {
										const current = agent.command !== null && agent.command === settings.agentCommand;
										const tag = badge(agent, current);
										return (
											<li key={agent.id}>
												<button
													type="button"
													className="agent-option"
													aria-pressed={current}
													disabled={saving !== null || agent.command === null}
													title={agent.homepage ?? undefined}
													onClick={() =>
														apply(
															{ agentId: agent.id },
															agent.name,
															`Using ${agent.name}. Notebooks use it for their next reply.`,
														)
													}
												>
													<span className="agent-option-head">
														<span className="agent-option-name">{agent.name}</span>
														{agent.version && <span className="agent-option-version">{agent.version}</span>}
														<span className={`agent-option-badge agent-option-badge-${tag.tone}`}>
															{saving === agent.name ? "Saving…" : tag.text}
														</span>
													</span>
													<span className="agent-option-desc">
														{agent.unavailable ? `Can’t run here: ${agent.unavailable}.` : agent.description}
													</span>
													{agent.command && <code className="agent-option-command">{agent.command}</code>}
												</button>
											</li>
										);
									})}
								</ul>
							)}
						</section>
						<form className="settings-form" onSubmit={save}>
							<label className="settings-field" htmlFor="workspace-agent-command">
								<span className="settings-label">Or any ACP command</span>
								<span className="settings-input-row">
									<input
										id="workspace-agent-command"
										className="settings-input settings-mono"
										value={draft}
										maxLength={AGENT_COMMAND_MAX_LENGTH}
										spellCheck={false}
										autoComplete="off"
										placeholder="agent acp"
										disabled={saving !== null}
										onChange={(event) => {
											setDraft(event.target.value);
											setStatus(null);
											setError(null);
										}}
									/>
									<button type="submit" className="settings-save" disabled={!canSave}>
										{saving === "command" ? "Saving…" : "Save"}
									</button>
								</span>
							</label>
							<p className="settings-note">{AGENT_COMMAND_HELP}</p>
						</form>
						<p className="settings-warning" role="note">
							Agents run on your machine with your permissions; only use agents you trust.
						</p>
						{error && (
							<p className="settings-message settings-error" role="alert">
								{error}
							</p>
						)}
						{status && (
							<p className="settings-message settings-saved" role="status">
								{status}
							</p>
						)}
					</>
				)}
				<section className="settings-display" aria-labelledby="display-settings-label">
					<span className="settings-label" id="display-settings-label">
						Display
					</span>
					<button
						type="button"
						className="mode-switch settings-switch"
						role="switch"
						aria-checked={showTitle}
						aria-describedby="show-title-help"
						onClick={() => onShowTitle(!showTitle)}
					>
						<span>Show notebook title in header</span>
						<span className="mode-switch-track" aria-hidden="true">
							<span />
						</span>
					</button>
					<p className="settings-note" id="show-title-help">
						Turn off to keep the title off screen when others can see it. Saved in this browser only.
					</p>
				</section>
			</div>
		</div>
	);
}
