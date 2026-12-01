/** AcpProcess: one configurable Agent Client Protocol agent per notebook.
 *
 * Speaks ACP over the child's stdin/stdout using @agentclientprotocol/sdk, normalizes its
 * updates into transport-neutral turn events, and serves Kyoshi's notebook tools to the
 * agent through a protected loopback MCP bridge.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	client as acpClient,
	methods,
	ndJsonStream,
	PROTOCOL_VERSION,
	RequestError,
} from "@agentclientprotocol/sdk";
import type * as acp from "@agentclientprotocol/sdk";
import type { AgentCommand, NotebookFormat, TeachingMode } from "../shared/types.ts";
import type {
	HostToolCall,
	HostToolResult,
	PromptFile,
	PromptOutcome,
	RpcAgentState,
	RpcFrame,
	RpcHostToolDefinition,
	RpcModel,
} from "./agent.ts";
import { HostMcpServer } from "./mcp.ts";
import { openSource } from "./sources.ts";

const SETUP_TIMEOUT_MS = 20_000;
const ABORT_GRACE_MS = 5_000;
const CLOSE_TIMEOUT_MS = 5_000;
const MAX_STDERR_LINES = 50;

const STORED_SESSION_FILE = "acp-session.json";

/** Raster formats image-capable models accept inline; other images travel as links. */
const INLINE_IMAGE_TYPES: Record<string, true> = { "image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true };

/** Paths in the text reach agents that ignore or cannot accept the attachment blocks. */
function attachmentList(files: PromptFile[]): string {
	return [
		"[kyoshi] The learner attached these files, saved locally; read them by path if their content is not already included:",
		...files.map((file) => `- ${file.name} (${file.mimeType}): ${file.path}`),
	].join("\n");
}

type StoredSession = {
	version: 1;
	sessionId: string;
	command: string;
	teachingMode: TeachingMode;
	/** Absent in records written before decks: a notebook session. */
	format?: NotebookFormat;
	agent?: string;
	updatedAt: string;
};

type PromptAbort = {
	promise: Promise<PromptOutcome>;
	resolve: (outcome: PromptOutcome) => void;
};

type PromptControl = {
	cancelled: boolean;
	abort: PromptAbort;
	timer?: ReturnType<typeof setTimeout>;
};

/** Splits a workspace agent command into argv without invoking a shell. Quotes group
 * whitespace (including empty quoted arguments) and a backslash escapes the next character
 * outside single quotes; malformed quoting/escapes are rejected rather than guessed. */
export function splitAgentCommand(command: string): string[] {
	const argv: string[] = [];
	let current = "";
	let tokenStarted = false;
	let quote: "'" | '"' | null = null;
	let escaped = false;
	for (const char of command) {
		if (escaped) {
			current += char;
			tokenStarted = true;
			escaped = false;
			continue;
		}
		if (quote === "'") {
			if (char === "'") quote = null;
			else current += char;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (quote === '"') {
			if (char === '"') quote = null;
			else current += char;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			tokenStarted = true;
			continue;
		}
		if (char === " " || char === "\t" || char === "\n") {
			if (tokenStarted) {
				argv.push(current);
				current = "";
				tokenStarted = false;
			}
			continue;
		}
		current += char;
		tokenStarted = true;
	}
	if (escaped) throw new Error("agent command ends with a dangling escape");
	if (quote) throw new Error("agent command has an unterminated quote");
	if (tokenStarted) argv.push(current);
	return argv;
}

/** The program a shell command line runs when the line is one plain command: no operators,
 * redirections, substitutions, or expansions outside single quotes, and a bare program name.
 * Quoted arguments may span lines. The command may end in one quoted heredoc (`<<'EOF'`),
 * whose body the shell passes on stdin unexpanded; nothing may follow its terminator line.
 * Agents that mount MCP tools as shell commands ask permission for these lines. */
export function plainCommandName(command: string): string | null {
	let quote: "'" | '"' | null = null;
	let escaped = false;
	for (let i = 0; i < command.length; i++) {
		const char = command[i] as string;
		if (escaped) {
			escaped = false;
			continue;
		}
		if (quote === "'") {
			if (char === "'") quote = null;
			continue;
		}
		if (char === "\\") {
			escaped = true;
			continue;
		}
		if (char === "$" || char === "`") return null;
		if (quote === '"') {
			if (char === '"') quote = null;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			continue;
		}
		if (char === "<") {
			const heredoc = /^<<[ \t]*(?:'([^'\n]+)'|"([^"$`\\\n]+)")[ \t]*\n/.exec(command.slice(i));
			const tag = heredoc?.[1] ?? heredoc?.[2];
			if (!heredoc || !tag) return null;
			// The first line equal to the tag ends the heredoc; anything after it would run as a command.
			const body = command.slice(i + heredoc[0].length).replace(/\n$/, "").split("\n");
			if (body.indexOf(tag) !== body.length - 1) return null;
			command = command.slice(0, i);
			break;
		}
		if (";&|>()\n\r".includes(char)) return null;
	}
	if (quote) return null;
	let argv: string[];
	try {
		argv = splitAgentCommand(command);
	} catch {
		return null;
	}
	const name = argv[0];
	return name && /^[\w-]+$/.test(name) ? name : null;
}

/** MCP request deadline for agents that read one from the environment: covers one MCQ verification (120 s) plus a queued call. */
const HOST_TOOL_TIMEOUT_MS = "300000";

function timeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	const timedOut = Promise.withResolvers<never>();
	const timer = setTimeout(() => {
		timedOut.reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
	}, ms);
	timer.unref?.();
	return Promise.race([promise, timedOut.promise]).finally(() => clearTimeout(timer));
}

function promptOutcomeFromStop(stopReason: acp.StopReason): PromptOutcome {
	if (stopReason === "cancelled") return { status: "aborted" };
	if (stopReason === "refusal") return { status: "error", error: "The agent refused the prompt." };
	return { status: "completed" };
}

function selectOptions(option: acp.SessionConfigOption): acp.SessionConfigSelectOption[] {
	if (option.type !== "select") return [];
	return option.options.flatMap((entry) => ("group" in entry ? entry.options : [entry]));
}

/** Optional per-model effort metadata carried in an ACP `_meta` extension. Never invented:
 * only surfaced when an agent explicitly advertises it on a model option. */
function advertisedEfforts(option: acp.SessionConfigSelectOption): string[] {
	const meta: unknown = option._meta;
	if (typeof meta !== "object" || meta === null) return [];
	let source: unknown = meta;
	if ("thinking" in meta) {
		const thinking: unknown = meta.thinking;
		if (typeof thinking === "object" && thinking !== null) source = thinking;
	}
	if (typeof source !== "object" || source === null) return [];
	const list = "efforts" in source ? source.efforts : "levels" in source ? source.levels : undefined;
	return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : [];
}

/** A config option as far as Kyoshi consumes it: a stable id and a supported selector type. */
function isConfigOption(value: unknown): value is acp.SessionConfigOption {
	if (typeof value !== "object" || value === null) return false;
	if (!("id" in value) || typeof value.id !== "string") return false;
	if (!("type" in value)) return false;
	if (value.type === "select") {
		return "currentValue" in value && typeof value.currentValue === "string" && "options" in value && Array.isArray(value.options);
	}
	if (value.type === "boolean") {
		return "currentValue" in value && typeof value.currentValue === "boolean";
	}
	return false;
}

/** The agent's ACP command or a useful explanation of why it could not be started. */
function spawnErrorMessage(command: string, error: unknown): string {
	const detail = error instanceof Error ? error.message : String(error);
	return `Cannot start ACP agent "${command}": ${detail}. Check that it is installed and that the workspace agent command starts it in ACP mode.`;
}

export class AcpProcess {
	dead = false;

	private readonly proc!: Bun.Subprocess<"pipe", "pipe", "pipe">;
	private readonly conn!: acp.ClientConnection;
	private readonly mcp: HostMcpServer;
	private eventListeners: ((frame: RpcFrame) => void)[] = [];
	private hostToolHandler: ((call: HostToolCall) => Promise<HostToolResult>) | null = null;
	private stderrLines: string[] = [];
	private stderrBuffer = "";
	private agentInfo: acp.Implementation | null = null;
	private capabilities: acp.AgentCapabilities = {};
	private authMethods: acp.AuthMethod[] = [];
	private configOptions: acp.SessionConfigOption[] = [];
	private legacyModels = false;
	private contextUsage: { tokens: number; contextWindow: number; percent: number } | null = null;
	private commands: AgentCommand[] = [];
	private sessionId: string | null = null;
	private freshSession = true;
	private starting: Promise<void> | null = null;
	private loadingSession = false;
	private promptControl: PromptControl | null = null;
	private abortBeforePrompt = false;
	private promptActive = false;
	private toolCallsStarted = new Set<string>();
	private toolCallsEnded = new Set<string>();
	private teachingPromptText: string | null = null;
	private shuttingDown = false;
	private forcingKill = false;
	private exitError: string | null = null;
	private hostToolSeq = 0;
	private readonly recordPath: string;

	constructor(
		private readonly options: {
			root: string;
			sessionDir: string;
			command: string;
			teachingMode: TeachingMode;
			/** A deck appends `prompts/deck.md` to the teaching prompt; default notebook. */
			format?: NotebookFormat;
			hostTools: RpcHostToolDefinition[];
			onFrame?: (frame: RpcFrame) => void;
			getContext?: () => string;
			/** Replaces the teaching prompt and notebook context prepended to a fresh
			 * session's first prompt. An empty string sends that prompt verbatim; used by
			 * verification sessions, which must not inherit teaching instructions. */
			firstPromptPrefix?: string;
		},
	) {
		this.recordPath = path.join(options.sessionDir, STORED_SESSION_FILE);
		this.mcp = new HostMcpServer({
			tools: options.hostTools,
			call: (name, args) => this.callHostTool(name, args),
		});

		const argv = splitAgentCommand(options.command);
		if (argv.length === 0) throw new Error("The workspace agent command is empty.");
		try {
			this.proc = Bun.spawn(argv, {
				cwd: options.root,
				// Some agents' MCP deadline is shorter than MCQ verification (up to 120 s): omp's
				// default is 30 s, so a timed-out pose_question still lands and the retry posts it twice.
				env: { OMP_MCP_TIMEOUT_MS: HOST_TOOL_TIMEOUT_MS, ...process.env },
				stdin: "pipe",
				stdout: "pipe",
				stderr: "pipe",
			});
		} catch (error) {
			throw new Error(spawnErrorMessage(options.command, error));
		}

		const writable = new WritableStream<Uint8Array>({
			write: async (chunk) => {
				try {
					this.proc.stdin.write(chunk);
					await this.proc.stdin.flush();
				} catch {
					// The child closed its stdin; exit handling reports the failure.
				}
			},
			close: () => {
				try {
					this.proc.stdin.end();
				} catch {
					// Already closed.
				}
			},
			abort: () => {
				try {
					this.proc.stdin.end();
				} catch {
					// Already closed.
				}
			},
		});

		const app = acpClient({ name: "kyoshi" })
			.onRequest(methods.client.session.requestPermission, ({ params }) => this.requestPermission(params))
			.onRequest(methods.client.fs.readTextFile, ({ params }) => this.readTextFile(params))
			.onNotification(methods.client.session.update, ({ params }) => this.onSessionUpdate(params));
		this.conn = app.connect(ndJsonStream(writable, this.proc.stdout));
		void this.pumpStderr();
		void this.proc.exited.then((code) => this.onExit(code ?? -1));
	}

	/** Initializes ACP, loads a saved session when the agent advertises it, otherwise creates one. */
	start(): Promise<void> {
		if (this.starting) return this.starting;
		if (this.dead) return Promise.reject(new Error(this.deadMessage()));
		this.starting = this.startInternal().catch((error) => {
			this.kill();
			throw error;
		});
		return this.starting;
	}

	private async startInternal(): Promise<void> {
		await this.mcp.start();
		const initialized = await this.withSetupTimeout(
			this.conn.agent.request(methods.agent.initialize, {
				protocolVersion: PROTOCOL_VERSION,
				clientCapabilities: {
					fs: { readTextFile: true, writeTextFile: false },
					session: { configOptions: { boolean: {} } },
				},
				clientInfo: { name: "kyoshi", version: "1" },
			}),
			"ACP initialize",
		).catch((error: unknown): never => {
			throw new Error(this.sessionSetupError(error));
		});
		if (initialized.protocolVersion !== PROTOCOL_VERSION) {
			throw new Error(
				`The agent speaks ACP protocol version ${initialized.protocolVersion}; Kyoshi supports version ${PROTOCOL_VERSION}. Update Kyoshi or choose another workspace agent command.`,
			);
		}
		this.agentInfo = initialized.agentInfo ?? null;
		this.capabilities = initialized.agentCapabilities ?? {};
		this.authMethods = initialized.authMethods ?? [];

		const stored = await this.readStoredSession();
		if (
			stored &&
			stored.command === this.options.command &&
			stored.teachingMode === this.options.teachingMode &&
			(stored.format ?? "notebook") === (this.options.format ?? "notebook") &&
			this.capabilities.loadSession === true
		) {
			try {
				this.loadingSession = true;
				const loaded = await this.withSetupTimeout(
					this.conn.agent.request(methods.agent.session.load, {
						sessionId: stored.sessionId,
						cwd: this.options.root,
						mcpServers: [this.mcp.stdioServer()],
					}),
					"ACP session load",
				);
				this.loadingSession = false;
				this.sessionId = stored.sessionId;
				this.freshSession = false;
				this.absorbSessionConfig(loaded);
				this.absorbLegacyModels(loaded);
				return;
			} catch (error) {
				this.loadingSession = false;
				console.warn(
					`kyoshi: could not load ACP session ${stored.sessionId} with "${this.options.command}": ${this.errorText(error)}. Starting a new session.`,
				);
				this.configOptions = [];
				this.commands = [];
				this.sessionId = null;
			}
		}

		let created: acp.NewSessionResponse;
		try {
			created = await this.withSetupTimeout(
				this.conn.agent.request(methods.agent.session.new, {
					cwd: this.options.root,
					mcpServers: [this.mcp.stdioServer()],
				}),
				"ACP session setup",
			);
		} catch (error) {
			throw new Error(this.sessionSetupError(error));
		}
		this.sessionId = created.sessionId;
		this.freshSession = true;
		this.absorbSessionConfig(created);
		this.absorbLegacyModels(created);
		await this.writeStoredSession({
			version: 1,
			sessionId: created.sessionId,
			command: this.options.command,
			teachingMode: this.options.teachingMode,
			...(this.options.format === "deck" ? { format: "deck" as const } : {}),
			...(this.agentInfo ? { agent: this.agentInfo.name } : {}),
			updatedAt: new Date().toISOString(),
		});
	}

	private withSetupTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
		return timeout(promise, SETUP_TIMEOUT_MS, `${label} with "${this.options.command}"`).catch(
			(error: unknown) => {
				const detail = this.exitedMessage() ?? this.errorText(error);
				const tail = this.stderrTail();
				throw new Error(`${detail}${tail ? `\nagent stderr:\n${tail}` : ""}`);
			},
		);
	}

	private sessionSetupError(error: unknown): string {
		const message = this.errorText(error);
		const auth = /auth|login|credential|api[ -]?key|unauthorized|sign.?in/i.test(message);
		if (!auth) return message;
		const methods = this.authMethods.map((method) => method.name).join(", ");
		const hint = methods
			? `The agent advertises these authentication methods: ${methods}. Authenticate the agent in a terminal first, then retry.`
			: "Authenticate the agent in a terminal first, then retry.";
		return `${message}\n${hint}`;
	}

	private async pumpStderr(): Promise<void> {
		const reader = this.proc.stderr.getReader();
		const decoder = new TextDecoder();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				this.stderrBuffer += decoder.decode(value, { stream: true });
				let nl: number;
				while ((nl = this.stderrBuffer.indexOf("\n")) !== -1) {
					const line = this.stderrBuffer.slice(0, nl);
					this.stderrBuffer = this.stderrBuffer.slice(nl + 1);
					if (line.trim()) {
						this.stderrLines.push(line);
						if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
					}
				}
			}
		} catch {
			// Streams are torn down on exit.
		}
	}

	stderrTail(): string {
		return this.stderrLines.slice(-10).join("\n");
	}

	private errorText(error: unknown): string {
		if (error instanceof RequestError) {
			const data = error.data === undefined ? "" : ` (${JSON.stringify(error.data)})`;
			return `${error.message}${data}`;
		}
		return error instanceof Error ? error.message : String(error);
	}

	private deadMessage(): string {
		const tail = this.stderrTail();
		return `ACP agent is not running${tail ? `: ${tail}` : "."}`;
	}

	/** A useful message once the child has an exit code, even if `onExit` has not run yet. */
	private exitedMessage(): string | null {
		const code = this.proc.exitCode;
		if (code === null) return null;
		if (this.exitError) return this.exitError;
		const tail = this.stderrTail();
		return `ACP agent "${this.options.command}" exited (code ${code})${tail ? `: ${tail}` : "."}`;
	}

	/** Sends one user turn. New sessions receive the teaching prompt and notebook context first.
	 * Attachments always reach the agent by absolute path in the text; images also go inline
	 * when the agent advertises image prompts, other files as ACP resource links. */
	async prompt(message: string, files: PromptFile[] = []): Promise<PromptOutcome> {
		this.abortBeforePrompt = false;
		if (this.dead) throw new Error(this.deadMessage());
		if (this.promptControl) throw new Error("An ACP prompt is already running.");
		await this.start();
		if (this.abortBeforePrompt) {
			this.abortBeforePrompt = false;
			return { status: "aborted" };
		}
		const sessionId = this.sessionId;
		if (!sessionId) throw new Error("The ACP agent has no active session.");

		// An advertised slash command must reach the agent verbatim; the teaching prompt
		// waits for the first ordinary message of a fresh session.
		const command = this.isCommand(message);
		const opening = this.freshSession && !command ? await this.firstPromptText(message) : message;
		// A command's input must stay verbatim; its files still travel as blocks.
		const text = files.length > 0 && !command ? `${opening}\n\n${attachmentList(files)}` : opening;
		const blocks = await Promise.all(files.map((file) => this.fileBlock(file)));
		if (this.abortBeforePrompt) {
			this.abortBeforePrompt = false;
			return { status: "aborted" };
		}
		const control: PromptControl = {
			cancelled: false,
			abort: Promise.withResolvers<PromptOutcome>(),
		};
		this.promptControl = control;
		this.promptActive = true;
		this.toolCallsStarted.clear();
		this.toolCallsEnded.clear();
		if (!command) this.freshSession = false;

		const request = this.conn.agent.request(methods.agent.session.prompt, {
			sessionId,
			prompt: [{ type: "text", text }, ...blocks],
		});
		const raced = await Promise.race([
			request.then(
				(response) => ({ kind: "response" as const, response }),
				(error: unknown) => ({ kind: "error" as const, error }),
			),
			control.abort.promise.then((outcome) => ({ kind: "aborted" as const, outcome })),
		]);
		clearTimeout(control.timer);
		if (this.promptControl === control) this.promptControl = null;
		this.promptActive = false;

		if (raced.kind === "aborted") return raced.outcome;
		if (raced.kind === "error") {
			if (control.cancelled) return { status: "aborted" };
			if (this.conn.signal.aborted && this.proc.exitCode === null) {
				try {
					await timeout(this.proc.exited, 2_000, "ACP agent exit");
				} catch {
					// Report the original request error below.
				}
			}
			return { status: "error", error: this.exitedMessage() ?? this.errorText(raced.error) };
		}
		if (control.cancelled) return { status: "aborted" };
		return promptOutcomeFromStop(raced.response.stopReason);
	}

	private isCommand(message: string): boolean {
		const name = /^\/(\S+)/.exec(message)?.[1];
		return name !== undefined && this.commands.some((command) => command.name === name);
	}

	private async fileBlock(file: PromptFile): Promise<acp.ContentBlock> {
		const uri = pathToFileURL(file.path).href;
		if (INLINE_IMAGE_TYPES[file.mimeType] && this.capabilities.promptCapabilities?.image) {
			const data = Buffer.from(await Bun.file(file.path).arrayBuffer()).toString("base64");
			return { type: "image", mimeType: file.mimeType, data, uri };
		}
		return { type: "resource_link", uri, name: file.name, mimeType: file.mimeType, size: file.size };
	}

	private async firstPromptText(message: string): Promise<string> {
		if (this.options.firstPromptPrefix !== undefined) {
			return this.options.firstPromptPrefix ? `${this.options.firstPromptPrefix}\n\n${message}` : message;
		}
		const teaching = await this.teachingPrompt();
		let context = "";
		try {
			context = this.options.getContext?.() ?? "";
		} catch (error) {
			console.warn(`kyoshi: notebook context for the ACP session was unavailable: ${this.errorText(error)}`);
		}
		const contextBlock = context
			? `\n\n# Notebook context\n\nCurrent notebook JSON, for continuity. Use it to avoid repeating solved material; never edit these files directly.\n\n${context}`
			: "";
		return `${teaching}${contextBlock}\n\n# Learner request\n\n${message}`;
	}

	private async teachingPrompt(): Promise<string> {
		if (this.teachingPromptText) return this.teachingPromptText;
		const file = this.options.teachingMode === "adhd" ? "teacher-adhd.md" : "teacher.md";
		const promptPath = fileURLToPath(new URL(`../../prompts/${file}`, import.meta.url));
		const fileHandle = Bun.file(promptPath);
		if (!(await fileHandle.exists())) {
			throw new Error(`Kyoshi's teaching prompt is missing at ${promptPath}.`);
		}
		let base = await fileHandle.text();
		if (this.options.format === "deck") {
			const deckPath = fileURLToPath(new URL("../../prompts/deck.md", import.meta.url));
			const deckFile = Bun.file(deckPath);
			if (!(await deckFile.exists())) throw new Error(`Kyoshi's deck prompt is missing at ${deckPath}.`);
			base = `${base.trimEnd()}\n\n${await deckFile.text()}`;
		}
		this.teachingPromptText = `${base}

# Using Kyoshi's notebook tools over ACP

Your notebook tools (\`pose_question\`, \`grade_response\`, \`show_tensor_diagram\`, \`revise_cell\`) are served by an MCP server named \`kyoshi\`. Depending on the agent, they may appear as \`pose_question\`, \`kyoshi_pose_question\`, \`kyoshi__pose_question\`, \`mcp__kyoshi_pose_question\`, or another MCP-prefixed form, either as tools or as shell commands; use the exact name your tool list or command catalog shows for the tool whose unprefixed name matches. Do not guess a bare name. A rejected or failed call does not mean the tools are unavailable: look up the listed name and call it again.

If the tools are shell commands, Kyoshi approves a shell call only when it is a single invocation of one notebook tool. Pass the JSON arguments on stdin through a quoted heredoc in that same call (\`<tool name> - <<'EOF'\`, the JSON, then \`EOF\` as the last line), or inline with \`-j '…'\`. Do not write the JSON to a temporary file, chain commands, pipe, or redirect: Kyoshi rejects every other shell command line, including lookups such as \`which\`, \`type\`, or \`command -v\`. Do not probe for the tools: read the exact name from your command catalog, and if a name fails with "command not found", use the MCP-prefixed name listed there.`;
		return this.teachingPromptText;
	}

	abort(): void {
		const control = this.promptControl;
		if (!control) this.abortBeforePrompt = true;
		if (control) {
			control.cancelled = true;
			this.promptActive = false;
			if (!control.timer) {
				control.timer = setTimeout(() => {
					if (this.promptControl !== control) return;
					// A cancel the agent never honoured leaves it running. Kill it so late text
					// and tool calls cannot leak into the next turn, then report the abort.
					this.promptControl = null;
					this.kill();
					control.abort.resolve({ status: "aborted" });
				}, ABORT_GRACE_MS);
				control.timer.unref?.();
			}
		}
		const sessionId = this.sessionId;
		if (sessionId && control && !this.dead) {
			void this.conn.agent
				.notify(methods.agent.session.cancel, { sessionId })
				.catch((error: unknown) => {
					this.stderrLines.push(`kyoshi: session/cancel failed: ${this.errorText(error)}`);
				});
		}
	}

	async getState(): Promise<RpcAgentState> {
		await this.start();
		const model = this.currentModel();
		const thinking = this.findConfig("thought_level");
		const fast = this.findFast();
		const fastValue = fast && fast.type === "boolean" ? fast.currentValue : undefined;
		return {
			...(model ? { model } : {}),
			...(thinking && thinking.type === "select" ? { thinkingLevel: thinking.currentValue } : {}),
			...(fastValue === undefined ? {} : { fastModeEnabled: fastValue, fastModeActive: fastValue }),
			...(this.contextUsage ? { contextUsage: this.contextUsage } : {}),
			commands: this.commands,
			capabilities: {
				models: this.findConfig("model") !== undefined,
				thinking: thinking !== undefined,
				fast: fast !== undefined,
			},
		};
	}

	async availableModels(): Promise<RpcModel[]> {
		await this.start();
		const option = this.findConfig("model");
		if (!option || option.type !== "select") return [];
		const provider = this.agentInfo?.name ?? "acp";
		return selectOptions(option).map((entry) => {
			const efforts = advertisedEfforts(entry);
			return {
				provider,
				id: entry.value,
				name: entry.name,
				...(efforts.length > 0 ? { thinking: { mode: "effort", efforts } } : {}),
			};
		});
	}

	async setModel(provider: string, modelId: string): Promise<void> {
		await this.start();
		const option = this.findConfig("model");
		if (!option || option.type !== "select") {
			throw new Error("The agent does not advertise a model selector.");
		}
		const advertised = selectOptions(option);
		if (!advertised.some((entry) => entry.value === modelId)) {
			throw new Error(`Unknown model ${provider}/${modelId} for the ACP agent.`);
		}
		const expectedProvider = this.agentInfo?.name ?? "acp";
		if (provider !== expectedProvider) {
			throw new Error(`Unknown model provider ${provider}; the agent advertises ${expectedProvider}.`);
		}
		if (this.legacyModels) {
			await this.conn.agent.request("session/set_model", {
				sessionId: this.sessionId!,
				modelId,
			});
			this.setCurrentValue(option.id, modelId);
			return;
		}
		const result = await this.conn.agent.request(methods.agent.session.setConfigOption, {
			sessionId: this.sessionId!,
			configId: option.id,
			value: modelId,
		});
		this.absorbSessionConfig(result);
	}

	async thinkingLevels(): Promise<string[]> {
		await this.start();
		const option = this.findConfig("thought_level");
		if (!option || option.type !== "select") return [];
		return selectOptions(option).map((entry) => entry.value);
	}

	async setThinkingLevel(level: string): Promise<void> {
		await this.start();
		const option = this.findConfig("thought_level");
		if (!option || option.type !== "select") {
			throw new Error("The agent does not advertise thinking levels.");
		}
		if (!selectOptions(option).some((entry) => entry.value === level)) {
			throw new Error(
				`Unknown thinking level ${level} (available: ${selectOptions(option).map((entry) => entry.value).join(", ")}).`,
			);
		}
		const result = await this.conn.agent.request(methods.agent.session.setConfigOption, {
			sessionId: this.sessionId!,
			configId: option.id,
			value: level,
		});
		this.absorbSessionConfig(result);
	}

	async setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }> {
		await this.start();
		const option = this.findFast();
		if (!option || option.type !== "boolean") {
			throw new Error("The agent does not advertise a fast mode option.");
		}
		const result = await this.conn.agent.request(methods.agent.session.setConfigOption, {
			sessionId: this.sessionId!,
			configId: option.id,
			type: "boolean",
			value: enabled,
		});
		this.absorbSessionConfig(result);
		const current = this.findFast();
		const value = current && current.type === "boolean" ? current.currentValue : enabled;
		return { enabled: value, active: value };
	}

	onEvent(fn: (frame: RpcFrame) => void): void {
		this.eventListeners.push(fn);
	}

	onHostToolCall(fn: (call: HostToolCall) => Promise<HostToolResult>): void {
		this.hostToolHandler = fn;
	}

	private emit(frame: RpcFrame): void {
		this.options.onFrame?.(frame);
		for (const fn of this.eventListeners) fn(frame);
	}

	private findConfig(category: string): acp.SessionConfigOption | undefined {
		return (
			this.configOptions.find((option) => option.category === category) ??
			this.configOptions.find((option) => option.id === category) ??
			(category === "thought_level"
				? this.configOptions.find((option) => option.id === "thinking")
				: undefined)
		);
	}

	private findFast(): acp.SessionConfigOption | undefined {
		return this.configOptions.find(
			(option) =>
				option.type === "boolean" &&
				(option.category === "fast" || /\bfast\b/i.test(`${option.id} ${option.name}`)),
		);
	}

	private currentModel(): RpcModel | null {
		const option = this.findConfig("model");
		if (!option || option.type !== "select") return null;
		const current = selectOptions(option).find((entry) => entry.value === option.currentValue);
		if (!current) return null;
		return { provider: this.agentInfo?.name ?? "acp", id: current.value, name: current.name };
	}

	private setCurrentValue(configId: string, value: string | boolean): void {
		this.configOptions = this.configOptions.map((option) => {
			if (option.id !== configId) return option;
			if (option.type === "select" && typeof value === "string") return { ...option, currentValue: value };
			if (option.type === "boolean" && typeof value === "boolean") return { ...option, currentValue: value };
			return option;
		});
	}

	/** Applies a session/new, session/load or set_config_option response without dropping the
	 * model catalog when an agent sends a partial update. */
	private absorbSessionConfig(response: unknown): void {
		if (typeof response !== "object" || response === null) return;
		if (!("configOptions" in response)) return;
		const raw = response.configOptions;
		if (!Array.isArray(raw)) return;
		const incoming = raw.filter(isConfigOption);
		if (incoming.length === 0) return;
		const previousModel = this.configOptions.find((option) => option.category === "model");
		const hasModel = incoming.some((option) => option.category === "model");
		this.configOptions = hasModel || !previousModel ? incoming : [...incoming, previousModel];
		this.legacyModels = false;
	}

	/** Older ACP agents advertised `models` on session/new before config options existed. */
	private absorbLegacyModels(response: unknown): void {
		if (this.findConfig("model") !== undefined) return;
		if (typeof response !== "object" || response === null) return;
		let list: unknown = "models" in response ? response.models : undefined;
		let current: unknown = "currentModelId" in response ? response.currentModelId : undefined;
		if (list === undefined && "availableModels" in response) list = response.availableModels;
		if (typeof list === "object" && list !== null && !Array.isArray(list)) {
			const nested = list;
			list =
				"availableModels" in nested
					? nested.availableModels
					: "available" in nested
						? nested.available
						: undefined;
			if (current === undefined) {
				current = "currentModelId" in nested ? nested.currentModelId : "current" in nested ? nested.current : undefined;
			}
		}
		if (!Array.isArray(list)) return;
		const options: acp.SessionConfigSelectOption[] = [];
		for (const entry of list) {
			if (typeof entry !== "object" || entry === null) continue;
			const value =
				"modelId" in entry && typeof entry.modelId === "string"
					? entry.modelId
					: "id" in entry && typeof entry.id === "string"
						? entry.id
						: null;
			if (!value) continue;
			const name = "name" in entry && typeof entry.name === "string" ? entry.name : value;
			options.push({ value, name });
		}
		if (options.length === 0) return;
		const currentValue = typeof current === "string" ? current : options[0]!.value;
		this.configOptions = [
			...this.configOptions,
			{
				id: "model",
				name: "Model",
				category: "model",
				type: "select",
				currentValue,
				options,
			},
		];
		this.legacyModels = true;
	}

	private onSessionUpdate(notification: acp.SessionNotification): void {
		// Commands may arrive while a session is created or loaded, before its id is known.
		const update = notification.update;
		if (update.sessionUpdate === "available_commands_update") {
			if (this.sessionId !== null && notification.sessionId !== this.sessionId) return;
			this.commands = update.availableCommands.map((command) => ({
				name: command.name,
				description: command.description,
				...(command.input?.hint ? { hint: command.input.hint } : {}),
			}));
			this.emit({ type: "commands_update" });
			return;
		}
		if (this.loadingSession) return;
		if (notification.sessionId !== this.sessionId) return;
		switch (update.sessionUpdate) {
			case "agent_message_chunk": {
				if (!this.promptActive || update.content.type !== "text") return;
				this.emit({
					type: "message_update",
					assistantMessageEvent: { type: "text_delta", delta: update.content.text },
				});
				return;
			}
			case "agent_thought_chunk": {
				if (!this.promptActive || update.content.type !== "text") return;
				this.emit({
					type: "message_update",
					assistantMessageEvent: { type: "thinking_delta", delta: update.content.text },
				});
				return;
			}
			case "tool_call": {
				if (!this.promptActive) return;
				this.startToolCall(update);
				this.endToolCallIfSettled(update.toolCallId, update.status, update.content ?? undefined);
				return;
			}
			case "tool_call_update": {
				if (!this.promptActive) return;
				const unseen = !this.toolCallsStarted.has(update.toolCallId);
				if (unseen) {
					this.startToolCall({
						toolCallId: update.toolCallId,
						title: update.title ?? update.name ?? update.kind ?? "tool",
						...(update.name ? { name: update.name } : {}),
						kind: update.kind ?? undefined,
						status: update.status ?? "in_progress",
						...(update.rawInput === undefined ? {} : { rawInput: update.rawInput }),
					});
				}
				this.endToolCallIfSettled(update.toolCallId, update.status, update.content ?? undefined);
				return;
			}
			case "config_option_update": {
				this.absorbSessionConfig({ configOptions: update.configOptions });
				return;
			}
			case "usage_update": {
				if (typeof update.used === "number" && typeof update.size === "number" && update.size > 0) {
					this.contextUsage = {
						tokens: update.used,
						contextWindow: update.size,
						percent: Math.round((update.used / update.size) * 100),
					};
				}
				return;
			}
			default:
				return;
		}
	}

	private startToolCall(call: {
		toolCallId: string;
		title: string;
		name?: string | null;
		kind?: acp.ToolKind;
		status?: acp.ToolCallStatus;
		rawInput?: unknown;
	}): void {
		if (this.toolCallsStarted.has(call.toolCallId)) return;
		this.toolCallsStarted.add(call.toolCallId);
		const raw = call.name ?? call.title ?? call.kind ?? "tool";
		const toolName = this.normalizeToolName(raw);
		const rawInput: unknown = call.rawInput;
		const args: Record<string, unknown> =
			typeof rawInput === "object" && rawInput !== null && !Array.isArray(rawInput)
				? Object.fromEntries(Object.entries(rawInput))
				: {};
		this.emit({ type: "tool_execution_start", toolCallId: call.toolCallId, toolName, args });
	}

	private endToolCallIfSettled(
		toolCallId: string,
		status: acp.ToolCallStatus | null | undefined,
		content: unknown,
	): void {
		if (status !== "completed" && status !== "failed") return;
		if (this.toolCallsEnded.has(toolCallId)) return;
		this.toolCallsEnded.add(toolCallId);
		const parts: string[] = [];
		if (Array.isArray(content)) {
			for (const block of content) {
				if (typeof block !== "object" || block === null || !("type" in block) || block.type !== "content") continue;
				const inner: unknown = block.content;
				if (typeof inner !== "object" || inner === null || !("type" in inner) || inner.type !== "text") continue;
				if ("text" in inner && typeof inner.text === "string") parts.push(inner.text);
			}
		}
		const text = parts.join("\n");
		this.emit({
			type: "tool_execution_end",
			toolCallId,
			isError: status === "failed",
			...(text ? { result: { content: [{ type: "text", text }] } } : {}),
		});
	}

	/** ACP surfaces MCP tools under agent-specific names; the turn runner knows the bare names. */
	private normalizeToolName(name: string): string {
		for (const tool of this.options.hostTools) {
			if (name === tool.name || name.endsWith(`_${tool.name}`) || name.endsWith(`__${tool.name}`)) {
				return tool.name;
			}
		}
		return name;
	}

	private requestPermission(
		params: acp.RequestPermissionRequest,
	): acp.RequestPermissionResponse {
		const rawName = params.toolCall.name ?? params.toolCall.title ?? "";
		const kind = params.toolCall.kind ?? "other";
		const rawInput = params.toolCall.rawInput as { command?: unknown } | null | undefined;
		// A notebook tool mounted as a shell command arrives as an `execute` request for that line.
		const commandName =
			kind === "execute" && typeof rawInput?.command === "string" ? plainCommandName(rawInput.command) : null;
		const toolName = this.normalizeToolName(commandName ?? rawName);
		const notebookTool = this.options.hostTools.some(
			(tool) => tool.name === toolName || (!commandName && tool.label.toLowerCase() === rawName.toLowerCase()),
		);
		const readOnly = notebookTool || kind === "read" || kind === "search" || kind === "fetch" || kind === "think";
		const preferred = readOnly ? "allow_once" : "reject_once";
		const option =
			params.options.find((candidate) => candidate.kind === preferred) ??
			(readOnly ? undefined : params.options.find((candidate) => candidate.kind === "reject_always"));
		if (!option) return { outcome: { outcome: "cancelled" } };
		return { outcome: { outcome: "selected", optionId: option.optionId } };
	}

	private async readTextFile(params: acp.ReadTextFileRequest): Promise<acp.ReadTextFileResponse> {
		// Resolve through the same realpath + hidden-file guard the preview pane uses, so a
		// symlink or a hidden path cannot escape the workspace.
		const requested = path.resolve(this.options.root, params.path);
		const relative = path.relative(this.options.root, requested);
		if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
			throw RequestError.resourceNotFound(params.path);
		}
		const file = await openSource(this.options.root, relative.split(path.sep).join("/"));
		if (!file) throw RequestError.resourceNotFound(params.path);
		let text = await file.text();
		if ((params.line !== undefined && params.line !== null) || (params.limit !== undefined && params.limit !== null)) {
			const lines = text.split("\n");
			const start = Math.max(0, (params.line ?? 1) - 1);
			const end = params.limit === undefined || params.limit === null ? undefined : start + params.limit;
			text = lines.slice(start, end).join("\n");
		}
		return { content: text };
	}

	/** Notebook tools are available only inside an active, uncancelled prompt. */
	private async callHostTool(name: string, args: unknown): Promise<HostToolResult> {
		if (this.dead) return { text: this.deadMessage(), isError: true };
		if (!this.promptActive || this.promptControl?.cancelled) {
			return {
				text: "Kyoshi notebook tools are available only while the teacher is answering a prompt. This call was ignored.",
				isError: true,
			};
		}
		const handler = this.hostToolHandler;
		if (!handler) return { text: `No host tool handler is registered for ${name}.`, isError: true };
		const id = `at_${++this.hostToolSeq}`;
		const call: HostToolCall = { id, toolCallId: id, toolName: name, arguments: args };
		try {
			return await handler(call);
		} catch (error) {
			return { text: this.errorText(error), isError: true };
		}
	}

	private async readStoredSession(): Promise<StoredSession | null> {
		let raw: string;
		try {
			raw = await readFile(this.recordPath, "utf8");
		} catch {
			return null;
		}
		try {
			const parsed: unknown = JSON.parse(raw);
			if (typeof parsed !== "object" || parsed === null) {
				console.warn(`kyoshi: ignoring malformed ACP session record at ${this.recordPath}.`);
				return null;
			}
			const version = "version" in parsed ? parsed.version : undefined;
			const sessionId = "sessionId" in parsed ? parsed.sessionId : undefined;
			const command = "command" in parsed ? parsed.command : undefined;
			const teachingMode = "teachingMode" in parsed ? parsed.teachingMode : undefined;
			if (
				version !== 1 ||
				typeof sessionId !== "string" ||
				!sessionId ||
				typeof command !== "string" ||
				(teachingMode !== "standard" && teachingMode !== "adhd")
			) {
				console.warn(`kyoshi: ignoring malformed ACP session record at ${this.recordPath}.`);
				return null;
			}
			const updatedAt = "updatedAt" in parsed && typeof parsed.updatedAt === "string" ? parsed.updatedAt : "";
			const agent = "agent" in parsed && typeof parsed.agent === "string" ? parsed.agent : undefined;
			const format = "format" in parsed && parsed.format === "deck" ? "deck" : undefined;
			return {
				version: 1,
				sessionId,
				command,
				teachingMode,
				updatedAt,
				...(format ? { format } : {}),
				...(agent ? { agent } : {}),
			};
		} catch (error) {
			console.warn(
				`kyoshi: ignoring unreadable ACP session record at ${this.recordPath}: ${this.errorText(error)}`,
			);
			return null;
		}
	}

	private async writeStoredSession(record: StoredSession): Promise<void> {
		await mkdir(this.options.sessionDir, { recursive: true });
		const temporary = `${this.recordPath}.${process.pid}.tmp`;
		await writeFile(temporary, JSON.stringify(record, null, 2) + "\n");
		await rename(temporary, this.recordPath);
	}

	private onExit(code: number): void {
		if (this.dead) return;
		this.dead = true;
		if (this.stderrBuffer.trim()) {
			this.stderrLines.push(this.stderrBuffer);
			this.stderrBuffer = "";
			if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
		}
		void this.mcp.close();
		const error = new Error(
			`ACP agent "${this.options.command}" exited (code ${code})${this.stderrTail() ? `: ${this.stderrTail()}` : "."}`,
		);
		this.exitError = error.message;
		try {
			this.conn.close(error);
		} catch {
			// The stream may already be closed.
		}
		this.promptControl?.abort.resolve({ status: "error", error: error.message });
	}

	/** Bounded graceful close: end the stream and stdin, then kill a hung agent. Agents flush
	 * their session transcript on EOF; `session/close` is deliberately not sent because it can
	 * release the resumable session that the next process needs. */
	async close(): Promise<void> {
		if (this.shuttingDown) return;
		this.shuttingDown = true;
		const alreadyDead = this.dead;
		try {
			this.conn.close();
		} catch {
			// Already closed.
		}
		try {
			this.proc.stdin.end();
		} catch {
			// Already closed.
		}
		let code: number | null = null;
		try {
			code = await timeout(this.proc.exited, CLOSE_TIMEOUT_MS, "ACP agent exit");
		} catch {
			this.forcingKill = true;
			this.proc.kill();
		}
		await this.mcp.close();
		if (!alreadyDead && !this.forcingKill && code !== null && code !== 0) {
			const tail = this.stderrTail();
			throw new Error(
				`ACP agent "${this.options.command}" failed to close cleanly (code ${code})${tail ? `: ${tail}` : "."}`,
			);
		}
	}

	kill(): void {
		this.forcingKill = true;
		if (!this.dead) {
			this.dead = true;
			this.promptControl?.abort.resolve({ status: "error", error: this.deadMessage() });
		}
		try {
			this.proc.kill();
		} catch {
			// Already gone.
		}
		try {
			this.conn.close();
		} catch {
			// Already closed.
		}
		void this.mcp.close();
	}
}
