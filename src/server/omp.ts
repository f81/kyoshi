/** OmpProcess: one omp agent process per notebook (step 4 of KYOSHI_PLAN.md). */
import type { TeachingMode } from "../shared/types.ts";

export type RpcHostToolDefinition = {
	name: string;
	label: string;
	description: string;
	parameters: object;
};

export type RpcFrame = { type: string } & Record<string, unknown>;

export type HostToolCall = {
	id: string;
	toolCallId: string;
	toolName: string;
	arguments: unknown;
};

export type HostToolResult = { text: string; isError?: boolean };

export type PromptOutcome = {
	status: "completed" | "aborted" | "error";
	error?: string;
};

type PendingSend = {
	resolve: (response: RpcFrame) => void;
	reject: (error: Error) => void;
};

type PendingPrompt = {
	resolve: (result: PromptOutcome) => void;
	reject: (error: Error) => void;
	outcome?: PromptOutcome;
};

/** The subset of omp's `Model` that Kyoshi reads. */
export type RpcModel = {
	provider: string;
	id: string;
	name?: string;
	thinking?: { mode?: string; efforts?: string[] };
};

/** The subset of omp's `get_state` payload that Kyoshi reads. */
export type RpcAgentState = {
	model?: RpcModel;
	thinkingLevel?: string;
	fastModeEnabled?: boolean;
	fastModeActive?: boolean;
	contextUsage?: { tokens: number; contextWindow: number; percent: number };
};

type ChunkFrame = {
	type: "rpc_chunk";
	chunkId: string;
	index: number;
	count: number;
	byteLength: number;
	data: string;
};

const READY_TIMEOUT_MS = 20_000;
const IDLE_KILL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_REASSEMBLED_BYTES = 64 * 1024 * 1024;

export class OmpProcess {
	dead = false;

	private proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
	private pendingSends = new Map<string, PendingSend>();
	private pendingPrompts = new Map<string, PendingPrompt>();
	private pendingHostTools = new Set<string>();
	private stderrLines: string[] = [];
	private eventListeners: ((frame: RpcFrame) => void)[] = [];
	private hostToolHandler: ((call: HostToolCall) => Promise<HostToolResult>) | null = null;
	private rawFrameListener: ((frame: RpcFrame) => void) | null = null;
	private nextId = 0;
	private idleTimer?: ReturnType<typeof setTimeout>;
	private stdoutBuffer = "";
	private decoder = new TextDecoder();
	private readonly ready = Promise.withResolvers<RpcFrame>();
	/** Protocol v2 chunk sequence being reassembled. */
	private chunk: { id: string; count: number; byteLength: number; parts: Uint8Array[]; size: number } | null = null;
	private maxReassembledBytes = DEFAULT_MAX_REASSEMBLED_BYTES;

	constructor(
		private options: {
			root: string;
			sessionDir: string;
			ompBin?: string;
			model?: string | null;
			thinking?: string;
			teachingMode: TeachingMode;
			hostTools: RpcHostToolDefinition[];
			onFrame?: (frame: RpcFrame) => void;
		},
	) {
		const ompBin = options.ompBin ?? process.env.KYOSHI_OMP_BIN ?? Bun.which("omp");
		if (!ompBin) {
			throw new Error(
				"omp binary not found. Install oh-my-pi or set KYOSHI_OMP_BIN to its path.",
			);
		}
		const pkg = new URL("../..", import.meta.url).pathname;
		const args = [
			"--mode",
			"rpc",
			"--no-title",
			"--no-extensions",
			"--no-skills",
			"--no-rules",
			"--no-lsp",
			"--cwd",
			options.root,
			"--session-dir",
			options.sessionDir,
			"--tools",
			"read,grep,glob,task,web_search",
			"--system-prompt",
			`${pkg}/omp/prompts/${options.teachingMode === "adhd" ? "teacher-adhd.md" : "teacher.md"}`,
			"-e",
			pkg,
			"--approval-mode",
			"yolo",
		];
		if (options.model) args.push("--model", options.model);
		if (options.thinking) args.push("--thinking", options.thinking);

		this.proc = Bun.spawn([ompBin, ...args], {
			cwd: options.root,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		});
		this.rawFrameListener = options.onFrame ?? null;
		void this.pumpStdout();
		void this.pumpStderr();
		void this.proc.exited.then((code) => this.onExit(code ?? -1));
	}

	/** Waits for the ready frame (20 s timeout), then performs the startup commands in order. */
	async start(): Promise<void> {
		const timer = setTimeout(() => {
			this.ready.reject(new Error(`omp did not become ready: ${this.stderrTail()}`));
		}, READY_TIMEOUT_MS);
		let readyFrame: RpcFrame;
		try {
			readyFrame = await this.ready.promise;
		} finally {
			clearTimeout(timer);
		}
		// v2 chunks oversized responses (the model catalog exceeds v1's 1 MiB frame cap).
		const versions = readyFrame.supportedProtocolVersions;
		if (Array.isArray(versions) && versions.includes(2)) {
			await this.send({ type: "negotiate_protocol", protocolVersion: 2 });
			if (typeof readyFrame.maxReassembledFrameBytes === "number") {
				this.maxReassembledBytes = readyFrame.maxReassembledFrameBytes;
			}
		}
		await this.send({ type: "set_event_filter", events: null, messageUpdates: "delta" });
		const opened = await this.send({ type: "open_session", sessionDir: this.options.sessionDir });
		if ((opened.data as { cancelled?: boolean } | undefined)?.cancelled) {
			throw new Error("omp session open cancelled");
		}
		await this.send({ type: "set_host_tools", tools: this.options.hostTools });
	}

	private async pumpStdout(): Promise<void> {
		const reader = (this.proc.stdout as ReadableStream).getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				this.stdoutBuffer += this.decoder.decode(value, { stream: true });
				let nl: number;
				while ((nl = this.stdoutBuffer.indexOf("\n")) !== -1) {
					const line = this.stdoutBuffer.slice(0, nl).trim();
					this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
					if (!line) continue;
					let frame: RpcFrame;
					try {
						frame = JSON.parse(line);
					} catch {
						continue;
					}
					this.handleLine(frame);
				}
			}
		} catch {
			// Stream torn down by kill(); exit handling takes over.
		}
	}

	private async pumpStderr(): Promise<void> {
		const reader = (this.proc.stderr as ReadableStream).getReader();
		const errDecoder = new TextDecoder();
		let buffer = "";
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += errDecoder.decode(value, { stream: true });
				let nl: number;
				while ((nl = buffer.indexOf("\n")) !== -1) {
					const line = buffer.slice(0, nl);
					buffer = buffer.slice(nl + 1);
					if (line.trim()) {
						this.stderrLines.push(line);
						if (this.stderrLines.length > 50) this.stderrLines.shift();
					}
				}
			}
		} catch {
			// Ignore.
		}
	}

	stderrTail(): string {
		return this.stderrLines.slice(-10).join("\n");
	}

	private touch(): void {
		clearTimeout(this.idleTimer);
		if (this.pendingPrompts.size > 0) return;
		this.idleTimer = setTimeout(() => this.kill(), IDLE_KILL_MS);
		this.idleTimer.unref?.();
	}

	/** Reassembles protocol v2 `rpc_chunk` sequences; any other frame passes straight through. */
	private handleLine(frame: RpcFrame): void {
		if (frame.type !== "rpc_chunk") {
			if (this.chunk) this.dropChunk("chunk sequence interrupted");
			this.handleFrame(frame);
			return;
		}
		const c = frame as unknown as ChunkFrame;
		if (
			typeof c.chunkId !== "string" ||
			!Number.isInteger(c.index) ||
			!Number.isInteger(c.count) ||
			c.count < 1 ||
			!Number.isInteger(c.byteLength) ||
			typeof c.data !== "string"
		) {
			this.dropChunk("malformed rpc_chunk");
			return;
		}
		if (c.index === 0) {
			if (this.chunk) this.dropChunk("chunk sequence interleaved");
			if (c.byteLength > this.maxReassembledBytes) {
				this.stderrLines.push(`kyoshi: rpc_chunk ${c.chunkId} exceeds reassembly limit`);
				return;
			}
			this.chunk = { id: c.chunkId, count: c.count, byteLength: c.byteLength, parts: [], size: 0 };
		}
		const seq = this.chunk;
		if (!seq || seq.id !== c.chunkId || seq.count !== c.count || seq.parts.length !== c.index) {
			this.dropChunk("chunk out of sequence");
			return;
		}
		const bytes = Buffer.from(c.data, "base64");
		seq.parts.push(bytes);
		seq.size += bytes.byteLength;
		if (seq.size > seq.byteLength) {
			this.dropChunk("chunk sequence longer than byteLength");
			return;
		}
		if (seq.parts.length < seq.count) return;
		this.chunk = null;
		if (seq.size !== seq.byteLength) {
			this.stderrLines.push(`kyoshi: rpc_chunk ${seq.id} length mismatch`);
			return;
		}
		let logical: RpcFrame;
		try {
			logical = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(seq.parts)));
		} catch {
			this.stderrLines.push(`kyoshi: rpc_chunk ${seq.id} is not valid UTF-8 JSON`);
			return;
		}
		this.handleFrame(logical);
	}

	private dropChunk(reason: string): void {
		this.stderrLines.push(`kyoshi: ${reason}${this.chunk ? ` (${this.chunk.id})` : ""}`);
		this.chunk = null;
	}

	private handleFrame(frame: RpcFrame): void {
		this.rawFrameListener?.(frame);
		if (frame.type === "ready") {
			this.ready.resolve(frame);
		}
		this.touch();
		switch (frame.type) {
			case "response": {
				const id = typeof frame.id === "string" ? frame.id : null;
				if (id === null) return;
				const pending = this.pendingSends.get(id);
				if (pending) {
					this.pendingSends.delete(id);
					if (frame.success === false) {
						pending.reject(
							new Error(typeof frame.error === "string" ? frame.error : "omp command failed"),
						);
					} else {
						pending.resolve(frame);
					}
				}
				const prompt = this.pendingPrompts.get(id);
				const data = frame.data as { agentInvoked?: boolean; status?: string } | undefined;
				if (prompt && data?.agentInvoked === false) {
					this.pendingPrompts.delete(id);
					prompt.resolve({
						status: data.status === "error" ? "error" : "completed",
						error: typeof frame.error === "string" ? frame.error : undefined,
					});
				}
				return;
			}
			case "prompt_result": {
				const id = typeof frame.id === "string" ? frame.id : null;
				const prompt = id === null ? undefined : this.pendingPrompts.get(id);
				if (!prompt) return;
				const outcome: PromptOutcome = {
					status: frame.status === "aborted" ? "aborted" : frame.status === "error" ? "error" : "completed",
					error: typeof frame.error === "string" ? frame.error : undefined,
				};
				// A yield can precede background-task follow-ups. Keep folding them into this turn.
				if (frame.sessionSettled === false) {
					prompt.outcome = outcome;
				} else {
					this.pendingPrompts.delete(id!);
					prompt.resolve(outcome);
				}
				return;
			}
			case "session_settled": {
				for (const [id, prompt] of this.pendingPrompts) {
					if (!prompt.outcome) continue;
					this.pendingPrompts.delete(id);
					prompt.resolve(prompt.outcome);
				}
				return;
			}
			case "host_tool_call": {
				const call = frame as unknown as HostToolCall;
				this.pendingHostTools.add(call.id);
				void this.dispatchHostTool(call);
				return;
			}
			case "host_tool_cancel": {
				this.pendingHostTools.delete(String(frame.targetId));
				return;
			}
			default:
				for (const fn of this.eventListeners) fn(frame);
		}
	}

	private async dispatchHostTool(call: HostToolCall): Promise<void> {
		let result: HostToolResult;
		try {
			result = this.hostToolHandler
				? await this.hostToolHandler(call)
				: { text: `Unknown host tool ${call.toolName}`, isError: true };
		} catch (error) {
			result = {
				text: error instanceof Error ? error.message : String(error),
				isError: true,
			};
		}
		if (!this.pendingHostTools.delete(call.id) || this.dead) return;
		const out: RpcFrame = {
			type: "host_tool_result",
			id: call.id,
			result: { content: [{ type: "text", text: result.text }] },
		};
		if (result.isError) out.isError = true;
		this.writeRaw(out);
	}

	private writeRaw(frame: RpcFrame): void {
		if (this.dead) return;
		this.proc.stdin.write(JSON.stringify(frame) + "\n");
		this.proc.stdin.flush();
	}

	send(cmd: RpcFrame): Promise<RpcFrame> {
		if (this.dead) return Promise.reject(new Error("omp process is dead"));
		const id = "k" + this.nextId++;
		const pending = Promise.withResolvers<RpcFrame>();
		this.pendingSends.set(id, pending);
		this.touch();
		this.writeRaw({ ...cmd, id });
		return pending.promise;
	}

	prompt(message: string): Promise<PromptOutcome> {
		if (this.dead) return Promise.reject(new Error("omp process is dead"));
		const id = "k" + this.nextId++;
		const pending = Promise.withResolvers<PromptOutcome>();
		this.pendingPrompts.set(id, pending);
		this.touch();
		this.writeRaw({ type: "prompt", id, message });
		return pending.promise;
	}

	abort(): void {
		this.writeRaw({ type: "abort" });
	}

	async getState(): Promise<RpcAgentState> {
		return ((await this.send({ type: "get_state" })).data ?? {}) as RpcAgentState;
	}

	async availableModels(): Promise<RpcModel[]> {
		const data = (await this.send({ type: "get_available_models" })).data as { models?: RpcModel[] } | undefined;
		return data?.models ?? [];
	}

	async setModel(provider: string, modelId: string): Promise<void> {
		await this.send({ type: "set_model", provider, modelId });
	}

	async thinkingLevels(): Promise<string[]> {
		const data = (await this.send({ type: "get_available_thinking_levels" })).data as { levels?: string[] } | undefined;
		return data?.levels ?? [];
	}

	/** omp accepts unknown levels silently; callers validate against thinkingLevels() first. */
	async setThinkingLevel(level: string): Promise<void> {
		await this.send({ type: "set_thinking_level", level });
	}

	async setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }> {
		return (await this.send({ type: "set_fast_mode", enabled })).data as { enabled: boolean; active: boolean };
	}

	onEvent(fn: (frame: RpcFrame) => void): void {
		this.eventListeners.push(fn);
	}

	onHostToolCall(fn: (call: HostToolCall) => Promise<HostToolResult>): void {
		this.hostToolHandler = fn;
	}

	private onExit(code: number): void {
		this.dead = true;
		clearTimeout(this.idleTimer);
		const error = new Error(`omp exited (code ${code}): ${this.stderrTail()}`);
		for (const pending of this.pendingSends.values()) pending.reject(error);
		this.pendingSends.clear();
		for (const pending of this.pendingPrompts.values()) pending.reject(error);
		this.pendingPrompts.clear();
		this.pendingHostTools.clear();
	}

	/** RPC EOF drains accepted work and flushes the saved transcript before exiting. */
	async close(): Promise<void> {
		if (this.dead) return;
		clearTimeout(this.idleTimer);
		this.proc.stdin.end();
		const code = await this.proc.exited;
		if (code !== 0) throw new Error(`omp failed to save session (code ${code}): ${this.stderrTail()}`);
	}

	kill(): void {
		if (this.dead) return;
		this.proc.kill();
	}
}
