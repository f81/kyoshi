/** Typed fetch helpers for the plan step 9 routes. All same-origin under
 * /api; non-2xx responses throw { status, error } parsed from { error }. */
import type { QuestionAnswer } from "@shared/cells/question";
import type { AgentModel, AgentModelRef, AgentStatus, Cell, Notebook, NotebookFormat, NotebookMeta } from "@shared/types";
import type { RegistryAgent, WorkspaceSettings } from "@shared/workspace-agent";

export interface WorkspaceInfo {
	root: string;
	name: string;
	notebooks: NotebookMeta[];
}

export interface SourceFile {
	path: string;
	size: number;
	/** Last modification, ms since epoch. */
	modified: number;
}

export interface SourceList {
	files: SourceFile[];
	truncated: boolean;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(path, {
		headers: init?.body ? { "Content-Type": "application/json" } : undefined,
		...init,
	});
	if (!res.ok) {
		let error = res.statusText;
		try {
			const body = await res.json();
			if (body && typeof body.error === "string") error = body.error;
		} catch {
			// keep statusText
		}
		throw { status: res.status, error };
	}
	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}

export function listWorkspace(): Promise<WorkspaceInfo> {
	return request<WorkspaceInfo>("/api/workspace");
}

export function getWorkspaceSettings(): Promise<WorkspaceSettings> {
	return request<WorkspaceSettings>("/api/workspace/settings");
}

/** Sets the ACP agent every notebook in this workspace runs: a command, or a listed
 * agent whose command the server looks up (it must already be installed). */
export function patchWorkspaceSettings(choice: { agentCommand: string } | { agentId: string }): Promise<WorkspaceSettings> {
	return request<WorkspaceSettings>("/api/workspace/settings", {
		method: "PATCH",
		body: JSON.stringify(choice),
	});
}

/** Agents in Kyoshi's agent list (`agents.json`), with how each would run on this machine. */
export function listRegistryAgents(): Promise<{ agents: RegistryAgent[] }> {
	return request("/api/agents");
}

export function createNotebook(format: NotebookFormat = "notebook"): Promise<Notebook> {
	return request<Notebook>("/api/notebooks", { method: "POST", body: JSON.stringify({ format }) });
}

export function getNotebook(id: string): Promise<Notebook> {
	return request<Notebook>(`/api/notebooks/${id}`);
}

export function patchNotebook(id: string, metadata: Partial<Pick<NotebookMeta, "title" | "teachingMode">>): Promise<NotebookMeta> {
	return request<NotebookMeta>(`/api/notebooks/${id}`, {
		method: "PATCH",
		body: JSON.stringify(metadata),
	});
}

export function deleteNotebook(id: string): Promise<void> {
	return request<void>(`/api/notebooks/${id}`, { method: "DELETE" });
}

/** A pasted or dropped file, base64-encoded for the prompt body. */
export interface PromptUpload {
	name: string;
	mimeType: string;
	data: string;
}

export function postPrompt(
	id: string,
	body: { text: string; parentId?: string; quote?: { cellId: string; text: string }; attachments?: PromptUpload[]; slideId?: string },
): Promise<{ turnId: string }> {
	return request<{ turnId: string }>(`/api/notebooks/${id}/prompt`, {
		method: "POST",
		body: JSON.stringify(body),
	});
}

/** Continue (or Skip) on a deck's last slide: the teacher shows the next one. */
export function continueDeck(id: string, slideId: string): Promise<{ turnId: string }> {
	return request<{ turnId: string }>(`/api/notebooks/${id}/continue`, { method: "POST", body: JSON.stringify({ slideId }) });
}

export function postAbort(id: string): Promise<void> {
	return request<void>(`/api/notebooks/${id}/abort`, { method: "POST" });
}

export function postResponse(
	nbId: string,
	cellId: string,
	response: QuestionAnswer,
): Promise<Cell> {
	return request<Cell>(`/api/notebooks/${nbId}/cells/${cellId}/response`, {
		method: "POST",
		body: JSON.stringify(response),
	});
}

export function getAgent(id: string): Promise<AgentStatus> {
	return request<AgentStatus>(`/api/notebooks/${id}/agent`);
}

export function patchAgent(
	id: string,
	patch: { model?: AgentModelRef; thinking?: string; fast?: boolean },
): Promise<AgentStatus> {
	return request<AgentStatus>(`/api/notebooks/${id}/agent`, { method: "PATCH", body: JSON.stringify(patch) });
}

export function listModels(id: string): Promise<{ models: AgentModel[] }> {
	return request(`/api/notebooks/${id}/agent/models`);
}

/** Makes this notebook's live model and effort the workspace default. */
export function saveAgentDefault(id: string): Promise<AgentStatus> {
	return request<AgentStatus>(`/api/notebooks/${id}/agent/default`, { method: "POST" });
}

export function listSources(): Promise<SourceList> {
	return request("/api/sources");
}

export function sourceRawUrl(path: string): string {
	return `/api/sources/raw?path=${encodeURIComponent(path)}`;
}

/** Where a prompt attachment's stored `path` is served. */
export function attachmentUrl(path: string): string {
	return `/api/${path.split("/").map(encodeURIComponent).join("/")}`;
}
