import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { approvalResponse, isWorkerEnv, textInput } from "../lib/index.ts";
import {
  PERMISSION_PROFILE,
  RPC_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
  replyInstructions,
  THREAD_OPTIONS,
  UNSUPPORTED_METHOD,
  MISSING_ROLLOUT,
} from "../constants/index.ts";
import type {
  Exec,
  ServerOptions,
  ActiveTurn,
  PendingRequest,
  ServerMessage,
  ServerResponses,
} from "../types/index.ts";

export const connectAppServer = ({
  command = "codex",
  turnTimeoutMs = TURN_TIMEOUT_MS,
  rpcTimeoutMs = RPC_TIMEOUT_MS,
  args,
  cwd,
  env,
  codeMode = () => false,
}: ServerOptions) => {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, PendingRequest>();
  const turns = new Map<string, ActiveTurn>();
  const loadedThreads = new Set<string>();
  let sequence = 0;
  let closed = false;
  const send = (message: object) =>
    child.stdin.write(JSON.stringify(message) + "\n");

  const close = () => {
    if (closed) return;
    closed = true;
    const error: Error & { threadMissing?: boolean } = new Error(
      "Codex app-server disconnected",
    );
    for (const rpc of pending.values()) rpc.reject(error);
    for (const turn of turns.values()) turn.reject(error);
    lines.close();
    child.kill();
  };

  child.once("error", close);
  child.once("exit", close);
  child.stdin.on("error", close);

  const request = async <M extends keyof ServerResponses>(
    method: M,
    params: object,
    timeoutMs = rpcTimeoutMs,
  ) => {
    if (closed) throw new Error("Codex app-server is closed");
    const id = ++sequence;
    const { promise, resolve, reject } =
      Promise.withResolvers<ServerResponses[M]>();
    pending.set(id, {
      method,
      resolve: (value) => resolve(value as ServerResponses[M]),
      reject,
    });
    const timeout = setTimeout(
      () => reject(new Error(`Codex ${method} timed out`)),
      timeoutMs,
    );
    try {
      send({ id, method, params });
      return await promise;
    } finally {
      clearTimeout(timeout);
      pending.delete(id);
    }
  };

  lines.on("line", (line) => {
    let message: ServerMessage;
    try {
      message = JSON.parse(line);
    } catch {
      close();
      return;
    }

    if (message.id !== undefined) {
      if (message.method) {
        const approval = approvalResponse(message.method);
        send(
          approval
            ? { id: message.id, result: approval }
            : {
                id: message.id,
                error: { code: UNSUPPORTED_METHOD, message: "Request denied" },
              },
        );
      } else {
        const rpc = pending.get(message.id);
        if (message.error && rpc) {
          const error: Error & { threadMissing?: boolean } = new Error(
            `Codex rejected ${rpc.method} (${message.error.code})`,
          );
          error.threadMissing =
            message.error.code === MISSING_ROLLOUT &&
            message.error.message?.startsWith(
              "no rollout found for thread id ",
            );
          rpc.reject(error);
        } else rpc?.resolve(message.result);
      }
      return;
    }

    const params = message.params;
    const turn = turns.get(params?.threadId);
    if (!turn) return;
    if (message.method === "turn/started") {
      turn.id ??= params.turn.id;
    } else if (
      message.method === "item/completed" &&
      params.turnId === turn.id
    ) {
      if (params.item.type !== "agentMessage") return;
      if (params.item.phase === "final_answer") turn.final = params.item.text;
      if (params.item.phase == null) turn.unclassified = params.item.text;
    } else if (
      message.method === "turn/completed" &&
      params.turn.id === turn.id
    ) {
      turn.finished = true;
      if (params.turn.status === "completed")
        turn.resolve(turn.final ?? turn.unclassified ?? "");
      else
        turn.reject(
          new Error(`Codex turn ended with status ${params.turn.status}`),
        );
    }
  });

  const openThread = async (threadId: string | null, repository?: string) => {
    const options = {
      ...THREAD_OPTIONS,
      cwd: repository ?? cwd,
      developerInstructions: repository
        ? replyInstructions(true) +
          " Implement the assigned task and test it. The bridge manages Git outside this checkout. Do not commit, push or publish yourself. Only after completing and testing the changes, end your summary with READY_FOR_PR on its own line to request a draft pull request. Otherwise explain what remains."
        : replyInstructions(false, codeMode()),
    };
    if (threadId && loadedThreads.has(threadId)) return threadId;
    // A thread created immediately before a crash might not have a rollout.
    const resumed =
      threadId &&
      (await request("thread/resume", { ...options, threadId }).catch(
        (error) => {
          if (
            !(
              error instanceof Error &&
              "threadMissing" in error &&
              error.threadMissing
            )
          )
            throw error;
          return null;
        },
      ));
    const response = resumed || (await request("thread/start", options));
    if (
      response.activePermissionProfile?.id !== PERMISSION_PROFILE ||
      response.sandbox.type !== "workspaceWrite"
    ) {
      throw new Error(
        "Codex did not activate the OnePM workspace permission profile",
      );
    }
    loadedThreads.add(response.thread.id);
    return response.thread.id;
  };

  const startTurn = async (
    threadId: string,
    text: string,
    onStarted?: () => void,
  ) => {
    const turn: ActiveTurn = Promise.withResolvers<string>();
    // A completion can arrive before the turn/start response.
    turn.promise.catch(() => {});
    turns.set(threadId, turn);
    let timeout;
    try {
      const response = await request("turn/start", {
        threadId,
        input: textInput(text),
      });
      turn.id ??= response.turn.id;
      timeout = setTimeout(
        () => turn.reject(new Error("Codex turn timed out")),
        turnTimeoutMs,
      );
      onStarted?.();
      return await turn.promise;
    } catch (error) {
      if (!closed && turn.id && !turn.finished) {
        turn.finished = true;
        await request("turn/interrupt", { threadId, turnId: turn.id }).catch(
          () => {},
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      turns.delete(threadId);
    }
  };

  const steer = async (threadId: string, text: string) => {
    const turn = turns.get(threadId);
    if (!turn?.id || turn.finished) return false;
    try {
      await request("turn/steer", {
        threadId,
        expectedTurnId: turn.id,
        input: textInput(text),
      });
      return true;
    } catch (error) {
      if (turn.finished) return false;
      throw error;
    }
  };

  // Runs in the sandbox of the configured permission profile, like a worker's
  // own shell. No sandbox option is passed: it would replace that profile.
  const exec: Exec = (command, directory, timeoutMs) =>
    request(
      "command/exec",
      {
        command,
        cwd: directory,
        timeoutMs,
        env: Object.fromEntries(
          Object.keys(env ?? process.env)
            .filter((name) => !isWorkerEnv(name))
            .map((name) => [name, null]),
        ),
      },
      timeoutMs + rpcTimeoutMs,
    );

  const ready = request("initialize", {
    capabilities: { experimentalApi: true },
    clientInfo: { name: "onepm_codex_bridge", version: "0.1.0" },
  })
    .then(() => send({ method: "initialized" }))
    .catch((error) => {
      close();
      throw error;
    });

  return {
    ready,
    openThread,
    startTurn,
    steer,
    exec,
    close,
    isClosed: () => closed,
  };
};
