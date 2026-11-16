/** Fake ACP agent for Kyoshi's integration tests.
 *
 * Speaks ACP v1 over stdin/stdout with a tiny provider ("fake") exposing the models
 * `plain` and `thinker`. Prompts stream `## Lesson\n\nHello from the fake teacher.`,
 * unless they ask for a directory-hang, an MCP call, or an error. Sessions persist under
 * `<cwd>/.kyoshi/fake-acp/` so a second process can exercise `session/load` replay.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import type * as acp from "@agentclientprotocol/sdk";

const WORKSPACE = process.cwd();
const STATE_DIR = path.join(WORKSPACE, ".kyoshi", "fake-acp");
const HANG = path.join(WORKSPACE, ".kyoshi", "HANG");
const LESSON = "## Lesson\n\nHello from the fake teacher.";

type Model = "plain" | "thinker";

type FakeSession = {
	sessionId: string;
	model: Model;
	thinking: string;
	fast: boolean;
	turns: { prompt: string; output: string; attachments?: unknown[] }[];
};

const sessions = new Map<string, FakeSession>();

await mkdir(STATE_DIR, { recursive: true });

function fileFor(sessionId: string): string {
	return path.join(STATE_DIR, `${sessionId}.json`);
}

async function persist(session: FakeSession): Promise<void> {
	await writeFile(fileFor(session.sessionId), JSON.stringify(session));
}

async function restore(sessionId: string): Promise<FakeSession | null> {
	try {
		const parsed: unknown = JSON.parse(await readFile(fileFor(sessionId), "utf8"));
		if (typeof parsed !== "object" || parsed === null) return null;
		if (!("model" in parsed) || (parsed.model !== "plain" && parsed.model !== "thinker")) return null;
		const turns =
			"turns" in parsed && Array.isArray(parsed.turns)
				? parsed.turns.flatMap((turn): { prompt: string; output: string }[] => {
						if (typeof turn !== "object" || turn === null) return [];
						if (!("prompt" in turn) || typeof turn.prompt !== "string") return [];
						const output = "output" in turn && typeof turn.output === "string" ? turn.output : "";
						return [{ prompt: turn.prompt, output }];
					})
				: [];
		const thinking = "thinking" in parsed && typeof parsed.thinking === "string" ? parsed.thinking : "off";
		const fast = "fast" in parsed && parsed.fast === true;
		return { sessionId, model: parsed.model, thinking, fast, turns };
	} catch {
		return null;
	}
}

function configOptions(session: FakeSession): acp.SessionConfigOption[] {
	const options: acp.SessionConfigOption[] = [
		{
			id: "mode",
			name: "Mode",
			category: "mode",
			type: "select",
			currentValue: "default",
			options: [
				{ value: "default", name: "Default" },
				{ value: "plan", name: "Plan" },
			],
		},
		{
			id: "model",
			name: "Model",
			category: "model",
			type: "select",
			currentValue: session.model,
			options: [
				{ value: "plain", name: "Plain" },
				{ value: "thinker", name: "Thinker" },
			],
		},
	];
	if (session.model === "thinker") {
		options.push({
			id: "thinking",
			name: "Thinking",
			category: "thought_level",
			type: "select",
			currentValue: session.thinking,
			options: [
				{ value: "off", name: "Off" },
				{ value: "low", name: "Low" },
				{ value: "high", name: "High" },
			],
		});
		options.push({
			id: "fast",
			name: "Fast mode",
			category: "fast",
			type: "boolean",
			currentValue: session.fast,
		});
	}
	return options;
}

function textOf(params: acp.PromptRequest): string {
	return params.prompt.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

function directive(text: string, marker: string): string | null {
	const index = text.lastIndexOf(marker);
	if (index === -1) return null;
	return text.slice(index + marker.length).split("\n")[0]!.trim();
}

// ---- Minimal MCP STDIO client: enough to prove the bridge and tool dispatch really work ----

type McpServerConfig = acp.McpServerStdio;

class FakeMcpClient {
	private proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | null = null;
	private decoder = new TextDecoder();
	private buffer = "";
	private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
	private nextId = 1;

	async connect(config: McpServerConfig): Promise<void> {
		const env: Record<string, string | undefined> = { ...process.env };
		for (const entry of config.env) env[entry.name] = entry.value;
		this.proc = Bun.spawn([config.command, ...config.args], {
			cwd: WORKSPACE,
			env,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
		void this.pump();
		await this.request("initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "fake-acp", version: "1" },
		});
		this.notify("notifications/initialized");
	}

	private async pump(): Promise<void> {
		const proc = this.proc;
		if (!proc) return;
		const reader = proc.stdout.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				this.buffer += this.decoder.decode(value, { stream: true });
				let nl: number;
				while ((nl = this.buffer.indexOf("\n")) !== -1) {
					const line = this.buffer.slice(0, nl).trim();
					this.buffer = this.buffer.slice(nl + 1);
					if (!line) continue;
					let message: unknown;
					try {
						message = JSON.parse(line);
					} catch {
						continue;
					}
					if (typeof message !== "object" || message === null || !("id" in message)) continue;
					const id = message.id;
					if (typeof id !== "number") continue;
					const pending = this.pending.get(id);
					if (!pending) continue;
					this.pending.delete(id);
					if ("error" in message) {
						const error: unknown = message.error;
						const errorMessage =
							typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
								? error.message
								: "MCP error";
						pending.reject(new Error(errorMessage));
					} else {
						pending.resolve("result" in message ? message.result : null);
					}
				}
			}
		} catch {
			// Process gone.
		}
	}

	private write(message: unknown): void {
		this.proc?.stdin.write(JSON.stringify(message) + "\n");
		this.proc?.stdin.flush();
	}

	private notify(method: string): void {
		this.write({ jsonrpc: "2.0", method });
	}

	private request(method: string, params: unknown): Promise<unknown> {
		const id = this.nextId++;
		const deferred = Promise.withResolvers<unknown>();
		this.pending.set(id, deferred);
		this.write({ jsonrpc: "2.0", id, method, params });
		const timer = setTimeout(() => {
			if (!this.pending.delete(id)) return;
			deferred.reject(new Error(`MCP ${method} timed out`));
		}, 5000);
		timer.unref?.();
		return deferred.promise.finally(() => clearTimeout(timer));
	}

	async listTools(): Promise<string[]> {
		const result = await this.request("tools/list", {});
		if (typeof result !== "object" || result === null || !("tools" in result) || !Array.isArray(result.tools)) {
			return [];
		}
		return result.tools.flatMap((tool): string[] =>
			typeof tool === "object" && tool !== null && "name" in tool && typeof tool.name === "string"
				? [tool.name]
				: [],
		);
	}

	async callTool(name: string, args: unknown): Promise<{ text: string; isError: boolean }> {
		const result = await this.request("tools/call", { name, arguments: args });
		if (typeof result !== "object" || result === null || !("content" in result) || !Array.isArray(result.content)) {
			return { text: "MCP returned no content", isError: true };
		}
		const text = result.content
			.flatMap((block): string[] =>
				typeof block === "object" && block !== null && "text" in block && typeof block.text === "string"
					? [block.text]
					: [],
			)
			.join("\n");
		return { text, isError: "isError" in result && result.isError === true };
	}

	close(): void {
		try {
			this.proc?.kill();
		} catch {
			// Already gone.
		}
	}
}

let sharedMcp: FakeMcpClient | null = null;
let mcpConfig: McpServerConfig | null = null;

async function mcp(): Promise<FakeMcpClient> {
	if (sharedMcp) return sharedMcp;
	if (!mcpConfig) throw new Error("fake-acp: no MCP server configuration was provided");
	sharedMcp = new FakeMcpClient();
	await sharedMcp.connect(mcpConfig);
	return sharedMcp;
}

type PendingPrompt = {
	resolve: (response: acp.PromptResponse) => void;
	onCancel: () => Promise<void>;
};

const pending = new Map<string, PendingPrompt>();
/** Cancel notifications that arrived before the prompt handler registered. */
const cancelledBeforePrompt = new Set<string>();

function parseCall(text: string, marker: string): { name: string; arguments: unknown } {
	const payload = directive(text, marker);
	if (!payload) throw new Error(`Missing fixture directive ${marker}`);
	const parsed: unknown = JSON.parse(payload);
	if (typeof parsed !== "object" || parsed === null || !("name" in parsed) || typeof parsed.name !== "string") {
		throw new Error(`Invalid fixture tool call ${marker}`);
	}
	return { name: parsed.name, arguments: "arguments" in parsed ? parsed.arguments : {} };
}

async function runPrompt(params: acp.PromptRequest, client: acp.AgentContext): Promise<acp.PromptResponse> {
	const session = sessions.get(params.sessionId);
	if (!session) throw RequestError.sessionNotFound(params.sessionId);
	const text = textOf(params);

	if (text.includes("EXIT_NOW")) {
		process.stderr.write("fake-acp: exiting on request\n");
		process.exit(7);
	}
	if (text.includes("PROMPT_ERROR")) {
		throw RequestError.internalError("fake prompt failure");
	}
	if (cancelledBeforePrompt.delete(session.sessionId)) {
		return { stopReason: "cancelled" };
	}

	const notify = async (update: acp.SessionUpdate): Promise<void> => {
		await client.notify(methods.client.session.update, { sessionId: session.sessionId, update });
	};
	const stream = async (output: string): Promise<void> => {
		await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: output } });
	};

	if (text.includes("HANG") || (await Bun.file(HANG).exists())) {
		const afterCancelCall = text.includes("MCP_AFTER_CANCEL");
		const deferred = Promise.withResolvers<acp.PromptResponse>();
		const onCancel = async (): Promise<void> => {
			if (afterCancelCall) {
				const call = parseCall(text, "MCP_AFTER_CANCEL:");
				let result: { text: string; isError: boolean };
				try {
					result = await (await mcp()).callTool(call.name, call.arguments);
				} catch (error) {
					result = { text: error instanceof Error ? error.message : String(error), isError: true };
				}
				await writeFile(
					path.join(WORKSPACE, ".kyoshi", "mcp-after-cancel.json"),
					JSON.stringify(result),
				);
			}
			deferred.resolve({ stopReason: "cancelled" });
		};
		pending.set(session.sessionId, { resolve: deferred.resolve, onCancel });
		if (cancelledBeforePrompt.delete(session.sessionId)) {
			pending.delete(session.sessionId);
			await onCancel();
			return deferred.promise;
		}
		await notify({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "waiting for cancel" } });
		return deferred.promise;
	}

	let output = LESSON;
	if (text.includes("READ_FILE:")) {
		const target = directive(text, "READ_FILE:") ?? "";
		try {
			const result = await client.request(methods.client.fs.readTextFile, {
				sessionId: session.sessionId,
				path: target,
			});
			output = `FILE:${result.content}`;
		} catch (error) {
			output = `FILE_ERROR:${error instanceof Error ? error.message : String(error)}`;
		}
	} else if (text.includes("MCP_LIST")) {
		const tools = await (await mcp()).listTools();
		output = `TOOLS: ${tools.join(",")}`;
	} else if (text.includes("MCP_CALL")) {
		const call = parseCall(text, "MCP_CALL:");
		try {
			const result = await (await mcp()).callTool(call.name, call.arguments);
			output = result.isError ? `TOOL_ERROR:${result.text}` : `TOOL_RESULT:${result.text}`;
		} catch (error) {
			throw RequestError.internalError(undefined, error instanceof Error ? error.message : String(error));
		}
	}

	const attachments = params.prompt.flatMap((block): unknown[] => {
		if (block.type === "image") return [{ type: block.type, mimeType: block.mimeType, uri: block.uri, bytes: Buffer.from(block.data, "base64").byteLength }];
		if (block.type === "resource_link") return [{ type: block.type, name: block.name, mimeType: block.mimeType, uri: block.uri, size: block.size }];
		return [];
	});
	session.turns.push({ prompt: text, output, ...(attachments.length > 0 ? { attachments } : {}) });
	await persist(session);
	await stream(output);
	return { stopReason: "end_turn" };
}

if (process.env.KYOSHI_FAKE_EXIT) {
	process.stderr.write("fake-acp: refusing to start\n");
	process.exit(2);
}

const app = agent({ name: "fake-acp" })
	.onRequest(methods.agent.initialize, () => {
		if (process.env.KYOSHI_FAKE_FAIL_INIT) {
			throw RequestError.internalError("fake initialize failure");
		}
		return {
			protocolVersion: PROTOCOL_VERSION,
			agentInfo: { name: "fake", title: "Fake ACP", version: "1.0.0" },
			authMethods: process.env.KYOSHI_FAKE_AUTH
				? [{ id: "fake-login", name: "Fake login", description: "Authenticate the fake agent" }]
				: undefined,
			agentCapabilities: {
				loadSession: true,
				promptCapabilities: { embeddedContext: true, image: true },
				sessionCapabilities: { close: {} },
			},
		};
	})
	.onRequest(methods.agent.session.new, async (context) => {
		if (process.env.KYOSHI_FAKE_AUTH) {
			throw RequestError.authRequired("Fake authentication required");
		}
		const stdio = context.params.mcpServers.find(
			(server): server is McpServerConfig => "command" in server && Array.isArray(server.args),
		);
		mcpConfig = stdio ?? null;
		const session: FakeSession = {
			sessionId: crypto.randomUUID(),
			model: "plain",
			thinking: "off",
			fast: false,
			turns: [],
		};
		sessions.set(session.sessionId, session);
		await persist(session);
		// Sent before the response, as some agents do, so the client does not know the id yet.
		await context.client.notify(methods.client.session.update, {
			sessionId: session.sessionId,
			update: {
				sessionUpdate: "available_commands_update",
				availableCommands: [
					{ name: "compact", description: "Compact the conversation", input: { hint: "[focus]" } },
					{ name: "init", description: "Create AGENTS.md" },
				],
			},
		});
		return {
			sessionId: session.sessionId,
			configOptions: configOptions(session),
		};
	})
	.onRequest(methods.agent.session.load, async (context) => {
		const stdio = context.params.mcpServers.find(
			(server): server is McpServerConfig => "command" in server && Array.isArray(server.args),
		);
		mcpConfig = stdio ?? null;
		const session = await restore(context.params.sessionId);
		if (!session) throw RequestError.sessionNotFound(context.params.sessionId);
		// Loading replays the transcript but starts from the provider's default model state;
		// Kyoshi re-applies the notebook's saved overrides after startup.
		session.model = "plain";
		session.thinking = "off";
		session.fast = false;
		sessions.set(session.sessionId, session);
		await persist(session);
		for (const turn of session.turns) {
			await context.client.notify(methods.client.session.update, {
				sessionId: session.sessionId,
				update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: turn.prompt } },
			});
			await context.client.notify(methods.client.session.update, {
				sessionId: session.sessionId,
				update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: turn.output } },
			});
		}
		return { configOptions: configOptions(session) };
	})
	.onRequest(methods.agent.session.setConfigOption, async (context) => {
		const session = sessions.get(context.params.sessionId);
		if (!session) throw RequestError.sessionNotFound(context.params.sessionId);
		if (context.params.configId === "model") {
			const value = context.params.value;
			if (value === "plain") {
				session.model = "plain";
			} else if (value === "thinker") {
				session.model = "thinker";
			} else {
				throw RequestError.invalidParams(undefined, `unknown model ${String(value)}`);
			}
			if (session.model === "plain") {
				session.thinking = "off";
				session.fast = false;
			}
		} else if (context.params.configId === "thinking") {
			if (session.model !== "thinker") throw RequestError.invalidParams(undefined, "thinking is unavailable for plain");
			const value = context.params.value;
			if (value === "off" || value === "low" || value === "high") {
				session.thinking = value;
			} else {
				throw RequestError.invalidParams(undefined, `unknown thinking level ${String(value)}`);
			}
		} else if (context.params.configId === "fast") {
			if (session.model !== "thinker") throw RequestError.invalidParams(undefined, "fast mode is unavailable for plain");
			if (!("type" in context.params) || context.params.type !== "boolean") {
				throw RequestError.invalidParams(undefined, "fast mode needs a boolean value");
			}
			session.fast = context.params.value === true;
		} else if (context.params.configId !== "mode") {
			throw RequestError.invalidParams(undefined, `unknown config option ${context.params.configId}`);
		}
		await persist(session);
		return { configOptions: configOptions(session) };
	})
	.onRequest(methods.agent.session.prompt, (context) => runPrompt(context.params, context.client))
	.onNotification(methods.agent.session.cancel, async (context) => {
		const entry = pending.get(context.params.sessionId);
		if (!entry) {
			cancelledBeforePrompt.add(context.params.sessionId);
			return;
		}
		pending.delete(context.params.sessionId);
		await entry.onCancel();
	})
	.onRequest(methods.agent.session.close, () => undefined);

const output = new WritableStream<Uint8Array>({
	write: async (chunk) => {
		await Bun.write(Bun.stdout, chunk);
	},
});
const connection = app.connect(ndJsonStream(output, Bun.stdin.stream()));
void connection.closed.then(() => process.exit(0));
