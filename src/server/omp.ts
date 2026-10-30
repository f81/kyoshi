/** OmpProcess: one omp agent process per notebook (step 4 of KYOSHI_PLAN.md). */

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
};

const READY_TIMEOUT_MS = 20_000;
const IDLE_KILL_MS = 15 * 60 * 1000;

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

	constructor(
		private options: {
			root: string;
			sessionDir: string;
			ompBin?: string;
			model?: string | null;
			thinking?: string;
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
			`${pkg}/omp/prompts/teacher.md`,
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
		try {
			await this.ready.promise;
		} finally {
			clearTimeout(timer);
		}
		await this.send({ type: "set_event_filter", events: null, messageUpdates: "delta" });
		await this.send({ type: "open_session", sessionDir: this.options.sessionDir });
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
					this.handleFrame(frame);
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
				this.pendingPrompts.delete(id!);
				prompt.resolve({
					status: frame.status === "aborted" ? "aborted" : frame.status === "error" ? "error" : "completed",
					error: typeof frame.error === "string" ? frame.error : undefined,
				});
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

	kill(): void {
		if (this.dead) return;
		this.proc.kill();
	}
}
