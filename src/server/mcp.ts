/** Protected loopback MCP handler for Kyoshi's notebook tools.
 *
 * ACP agents cannot be handed an in-process tool handler, so each ACP session gets a
 * STDIO MCP server (mcp-bridge.ts) that the agent spawns. That bridge forwards each MCP
 * message to this server over 127.0.0.1 with a per-process bearer token; the server
 * dispatches `tools/call` into the notebook's host-tool handler.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { HostToolResult, RpcHostToolDefinition } from "./agent.ts";

/** MCP tool call requested by an agent. */
export type McpToolCall = (name: string, args: unknown) => Promise<HostToolResult>;

export interface HostMcpServerOptions {
	tools: RpcHostToolDefinition[];
	call: McpToolCall;
}

const BRIDGE_PATH = fileURLToPath(new URL("./mcp-bridge.ts", import.meta.url));

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
	jsonrpc?: unknown;
	id?: JsonRpcId;
	method?: unknown;
	params?: unknown;
};

type JsonRpcResponse = {
	jsonrpc: "2.0";
	id: JsonRpcId;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
};

function response(id: JsonRpcId, result: unknown): JsonRpcResponse {
	return { jsonrpc: "2.0", id, result };
}

function failure(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
	return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Host-tool MCP server bound to one loopback port and one random bearer token. */
export class HostMcpServer {
	private readonly token = randomBytes(24).toString("hex");
	private server: Bun.Server<undefined> | null = null;
	private url = "";
	private starting: Promise<void> | null = null;

	constructor(private readonly options: HostMcpServerOptions) {}

	get endpoint(): string {
		return this.url;
	}

	/** Starts the loopback server once; concurrent callers share the startup. */
	start(): Promise<void> {
		if (this.server) return Promise.resolve();
		if (this.starting) return this.starting;
		const started = Promise.withResolvers<void>();
		this.starting = started.promise.finally(() => {
			this.starting = null;
		});
		try {
			this.server = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: (req, server) => this.fetch(req, server),
			});
			this.url = `http://127.0.0.1:${this.server.port}/mcp`;
			started.resolve();
		} catch (error) {
			started.reject(new Error(`Cannot start the Kyoshi MCP server: ${(error as Error).message}`));
		}
		return this.starting;
	}

	async close(): Promise<void> {
		const server = this.server;
		this.server = null;
		if (server) await server.stop(true);
	}

	/** The STDIO MCP server definition handed to the ACP agent at session/new and session/load. */
	stdioServer(): {
		name: string;
		command: string;
		args: string[];
		env: { name: string; value: string }[];
	} {
		return {
			name: "kyoshi",
			command: process.execPath,
			args: [BRIDGE_PATH],
			env: [
				{ name: "KYOSHI_MCP_URL", value: this.url },
				{ name: "KYOSHI_MCP_TOKEN", value: this.token },
			],
		};
	}

	private authorized(req: Request, server: Bun.Server<undefined>): boolean {
		const address = server.requestIP(req)?.address;
		if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
		const header = req.headers.get("authorization") ?? "";
		const prefix = "Bearer ";
		if (!header.startsWith(prefix)) return false;
		const supplied = Buffer.from(header.slice(prefix.length), "utf8");
		const expected = Buffer.from(this.token, "utf8");
		return supplied.length === expected.length && timingSafeEqual(supplied, expected);
	}

	private async fetch(req: Request, server: Bun.Server<undefined>): Promise<Response> {
		const url = new URL(req.url);
		if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
		if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
		if (!this.authorized(req, server)) return new Response("Unauthorized", { status: 401 });
		let body: unknown;
		try {
			body = await req.json();
		} catch {
			return this.json(failure(null, -32700, "Parse error: the MCP bridge sent invalid JSON"));
		}
		const result = await this.handle(body);
		if (!result) return new Response(null, { status: 202 });
		return this.json(result);
	}

	private json(value: unknown): Response {
		return new Response(JSON.stringify(value), {
			headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
		});
	}

	/** Handles one MCP JSON-RPC message. Notifications return null (HTTP 202). */
	async handle(message: unknown): Promise<JsonRpcResponse | null> {
		if (typeof message !== "object" || message === null || Array.isArray(message)) {
			return failure(null, -32600, "Invalid Request: expected a JSON-RPC object");
		}
		const request = message as JsonRpcRequest;
		if (typeof request.method !== "string") {
			return failure(typeof request.id === "string" || typeof request.id === "number" ? request.id : null, -32600, "Invalid Request: missing method");
		}
		const idValid = typeof request.id === "string" || typeof request.id === "number";
		const id: JsonRpcId = idValid ? request.id! : null;
		try {
			switch (request.method) {
				case "initialize": {
					const params: unknown = request.params;
					const protocolVersion =
						typeof params === "object" &&
						params !== null &&
						"protocolVersion" in params &&
						typeof params.protocolVersion === "string"
							? params.protocolVersion
							: "2025-06-18";
					if (!idValid) return null;
					return response(id, {
						protocolVersion,
						capabilities: { tools: { listChanged: false } },
						serverInfo: { name: "kyoshi", version: "1" },
						instructions:
							"Kyoshi notebook tools. pose_question adds a question cell, grade_response records feedback for a free-response answer, show_tensor_diagram adds a diagram cell, and revise_cell edits the target cell of an Ask revision.",
					});
				}
				case "notifications/initialized":
				case "notifications/cancelled":
					return null;
				case "ping":
					if (!idValid) return null;
					return response(id, {});
				case "tools/list":
					if (!idValid) return null;
					return response(id, {
						tools: this.options.tools.map((tool) => ({
							name: tool.name,
							title: tool.label,
							description: tool.description,
							inputSchema: tool.parameters,
						})),
					});
				case "tools/call": {
					if (!idValid) return null;
					const raw: unknown = request.params;
					if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
						return failure(id, -32602, "Invalid params: tools/call needs { name, arguments }");
					}
					const name = "name" in raw ? raw.name : undefined;
					const args = "arguments" in raw ? raw.arguments : undefined;
					if (typeof name !== "string" || !name) return failure(id, -32602, "Invalid params: tool name must be a string");
					if (!this.options.tools.some((tool) => tool.name === name)) {
						return failure(id, -32602, `Unknown tool: ${name}`);
					}
					let outcome: HostToolResult;
					try {
						outcome = await this.options.call(name, args ?? {});
					} catch (error) {
						outcome = { text: error instanceof Error ? error.message : String(error), isError: true };
					}
					return response(id, {
						content: [{ type: "text", text: outcome.text }],
						...(outcome.isError ? { isError: true } : {}),
					});
				}
				default:
					if (!idValid) return null;
					return failure(id, -32601, `Method not found: ${request.method}`);
			}
		} catch (error) {
			return failure(id, -32603, error instanceof Error ? error.message : String(error));
		}
	}
}
