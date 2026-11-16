import type { AgentCommand } from "../shared/types.ts";

/** Transport-independent events consumed by the notebook turn runner. */
export type RpcHostToolDefinition = {
	name: string;
	label: string;
	description: string;
	parameters: object;
};
export type RpcFrame = { type: string } & Record<string, unknown>;
export type HostToolCall = { id: string; toolCallId: string; toolName: string; arguments: unknown };
export type HostToolResult = { text: string; isError?: boolean };
export type PromptOutcome = { status: "completed" | "aborted" | "error"; error?: string };
/** A learner attachment handed to the agent; `path` is absolute. */
export type PromptFile = { name: string; mimeType: string; size: number; path: string };
export type RpcModel = {
	provider: string;
	id: string;
	name?: string;
	thinking?: { mode?: string; efforts?: string[] };
};
export type RpcAgentState = {
	model?: RpcModel;
	thinkingLevel?: string;
	fastModeEnabled?: boolean;
	fastModeActive?: boolean;
	contextUsage?: { tokens: number; contextWindow: number; percent: number };
	commands?: AgentCommand[];
	capabilities?: { models: boolean; thinking: boolean; fast: boolean };
};
