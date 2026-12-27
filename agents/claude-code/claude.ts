import { spawn, type ChildProcess } from "node:child_process";
import { getSessionInfo, query, type McpServerConfig, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

export type SessionEvents = {
  onStart: (sessionId: string) => void;
  /** 1つの返事が終わった。作業中に足した発言は、まとめて1つの返事になることがある。 */
  onReply: (text: string) => void;
  onFailure: (reason: string) => void;
  onCompact: () => void;
  /** 渡したものをすべて終えて、裏で動いている作業もなくなった。 */
  onIdle: () => void;
  /** プロセスが終わった。`close` を呼んだときは呼ばれない。 */
  onExit: (reason: string) => void;
};

export type Session = {
  send: (text: string) => void;
  compact: () => void;
  /** 作業中か、裏で動いている作業がある。 */
  isBusy: () => boolean;
  /** 作業中でも終わらせる。実行中のコマンドと裏の作業も止まり、プロセスが終わると解決する。 */
  close: () => Promise<void>;
};

export type OpenSession = (options: { resume: string | null; instructions: string; tools: McpServerConfig; events: SessionEvents }) => Promise<Session>;

type Config = { cwd: string; executable: string; env: Record<string, string | undefined> };

const userMessage = (content: string, composed: boolean): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content },
  parent_tool_use_id: null,
  // 他の参加者が書いた文なので、スラッシュコマンドや `@ファイル` として解釈させない。
  ...(composed && { client_composed: true }),
});

/** 手が空いてから、本当に終わったと見なすまでの時間。続けて渡した発言や、裏の作業が終わった知らせで、すぐに動き出すことがある。 */
const SETTLE_MS = 2_000;

/** 終わるように頼んでから、強制的に終わらせるまでの時間。 */
const KILL_AFTER_MS = 5_000;

/** 後から足せる入力。閉じるまで終わらない。 */
const createInput = () => {
  const queue: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  return {
    push(message: SDKUserMessage) {
      queue.push(message);
      wake?.();
    },
    close() {
      closed = true;
      wake?.();
    },
    async *stream() {
      while (!closed) {
        const next = queue.shift();
        if (next) yield next;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
};

/** Claude Code を1つ立ち上げ、開いたままにする。権限の扱いは、手元で使うときの auto mode と同じ。 */
export const createSessionOpener =
  ({ cwd, executable, env }: Config): OpenSession =>
  async ({ resume, instructions, tools, events }) => {
    // 記録が消えているセッションを指定すると起動に失敗するので、新しく始める。
    const known = resume !== null && (await getSessionInfo(resume, { dir: cwd })) !== undefined;
    const input = createInput();
    let busy = false;
    let running = false;
    let settling: ReturnType<typeof setTimeout> | undefined;
    let backgroundTasks = 0;
    let closed = false;

    let child: ChildProcess | undefined;
    let exited = Promise.resolve();

    const conversation = query({
      prompt: input.stream(),
      options: {
        cwd,
        ...(known && { resume }),
        pathToClaudeCodeExecutable: executable,
        // SDK に任せると、閉じてから実行中のコマンドが止まるまでに数秒かかり、終わったことも分からない。
        spawnClaudeCodeProcess({ command, args, cwd, env, signal }) {
          const started = spawn(command, args, { cwd, env, signal, stdio: ["pipe", "pipe", "ignore"] });
          child = started;
          exited = new Promise((resolve) => {
            started.once("exit", () => resolve());
            started.once("error", () => resolve());
          });
          return started;
        },
        env: { ...env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1" },
        permissionMode: "auto",
        // 答える人がいないので、確認が要る操作は待たずに断る。
        permissionPrompts: "none",
        disallowedTools: ["AskUserQuestion", "EnterPlanMode"],
        systemPrompt: { type: "preset", preset: "claude_code", append: instructions },
        mcpServers: { partyline: tools },
        allowedTools: ["mcp__partyline__*"],
      },
    });

    const settle = () => {
      clearTimeout(settling);
      if (!busy || running || backgroundTasks > 0) return;
      settling = setTimeout(() => {
        busy = false;
        events.onIdle();
      }, SETTLE_MS);
    };

    const receive = (message: SDKMessage) => {
      if (message.type === "result") {
        if (message.subtype !== "success") events.onFailure(message.errors.join("\n") || message.subtype);
        else if (message.is_error) events.onFailure(message.result);
        else if (message.result.trim()) events.onReply(message.result);
        return;
      }
      if (message.type !== "system") return;
      if (message.subtype === "init") events.onStart(message.session_id);
      else if (message.subtype === "compact_boundary") events.onCompact();
      else if (message.subtype === "background_tasks_changed") {
        backgroundTasks = message.tasks.length;
        settle();
      } else if (message.subtype === "session_state_changed") {
        running = message.state !== "idle";
        busy ||= running;
        settle();
      }
    };

    void (async () => {
      let reason = "Claude Code が終了しました";
      try {
        for await (const message of conversation) receive(message);
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      clearTimeout(settling);
      if (!closed) events.onExit(reason);
    })();

    const push = (message: SDKUserMessage) => {
      clearTimeout(settling);
      busy = true;
      running = true;
      input.push(message);
    };
    return {
      send: (text) => push(userMessage(text, true)),
      compact: () => push(userMessage("/compact", false)),
      isBusy: () => busy,
      async close() {
        closed = true;
        clearTimeout(settling);
        child?.kill("SIGTERM");
        const force = setTimeout(() => child?.kill("SIGKILL"), KILL_AFTER_MS);
        await exited;
        clearTimeout(force);
        input.close();
        conversation.close();
      },
    };
  };
