/** Workspace agent settings shared by the server and browser. The configured
 * command includes its ACP arguments and is executed verbatim in the workspace.
 * Kyoshi has no default agent: a workspace runs nothing until one is chosen. */

/** Longest accepted command, in characters. */
export const AGENT_COMMAND_MAX_LENGTH = 4096;

/** How a saved command takes effect, shown under the field. */
export const AGENT_COMMAND_HELP =
	"Idle agents restart with the new command. Workspaces that are mid-reply must finish first; Kyoshi itself does not need a restart.";

/** Error code for agent routes and prompts while the workspace has no agent. */
export const AGENT_NOT_CONFIGURED = "agent_not_configured";

/** GET/PATCH /api/workspace/settings payload. `null` until an agent is chosen. */
export interface WorkspaceSettings {
	agentCommand: string | null;
}

/** One agent from Kyoshi's agent list (`agents.json`), as `GET /api/agents` lists it. */
export interface RegistryAgent {
	id: string;
	name: string;
	/** Listed version; empty when the list has none. */
	version: string;
	description: string;
	/** Website, else repository. */
	homepage: string | null;
	/** How Kyoshi runs it: an npm package's CLI, a Python package run by uvx, a platform binary,
	 * a CLI from its publisher's own installer (`system`), or an agent whose launch command isn't
	 * listed yet (`manual`). Kyoshi never installs or downloads agents. */
	distribution: "npm" | "python" | "binary" | "system" | "manual";
	/** The command Kyoshi saves when this agent is chosen; `null` when it can't run here. */
	command: string | null;
	/** The executable that must be on PATH for this agent to run, when it isn't; `null` otherwise. */
	missing: string | null;
	/** Why this agent cannot run on this machine, or `null`. */
	unavailable: string | null;
}
