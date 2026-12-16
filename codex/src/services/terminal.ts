import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  FAILURE_EXIT,
  RPC_TIMEOUT_MS,
  SOCKET_RETRY_MS,
  TERMINAL_INSTRUCTIONS,
} from "../constants/index.ts";
import { terminalArgs } from "../lib/index.ts";
import { createTerminalReports } from "./terminal-reports.ts";
import type { TaskReport, TerminalEvent } from "../types/index.ts";

export const openTerminal = async (
  profile: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  history: TaskReport[],
  onExit: (code: number | null) => void,
) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-ui-"));
  const path = join(dir, "ui.sock");
  const address = "unix://" + path;
  const host = spawn(
    "codex",
    [
      ...terminalArgs(profile),
      "-c",
      "developer_instructions=" + JSON.stringify(TERMINAL_INSTRUCTIONS),
      "app-server",
      "--listen",
      address,
    ],
    { cwd, env, stdio: "ignore" },
  );
  let terminal: ReturnType<typeof spawn> | undefined;
  let channel: WebSocket | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    terminal?.kill();
    channel?.terminate();
    host.kill();
    rmSync(dir, { recursive: true, force: true });
  };
  const finish = (code: number | null) => {
    if (closed) return;
    close();
    onExit(code);
  };
  const fail = () => finish(FAILURE_EXIT);
  host.once("error", fail);
  host.once("exit", fail);
  let sequence = 0;
  try {
    const deadline = Date.now() + RPC_TIMEOUT_MS;
    while (!existsSync(path) && !closed && Date.now() < deadline)
      await delay(SOCKET_RETRY_MS);
    if (closed || !existsSync(path))
      throw new Error("Terminal server unavailable");
    const socket = new WebSocket("ws+unix://" + path + ":/", {
      handshakeTimeout: RPC_TIMEOUT_MS,
    });
    channel = socket;
    await once(socket, "open");
    socket.on("error", fail);
    socket.on("close", fail);
    const ready = Promise.withResolvers<void>();
    const initId = ++sequence;
    const reports = createTerminalReports(
      history,
      (method, params) => {
        const id = ++sequence;
        if (socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify({ id, method, params }));
        return id;
      },
      (warning) => process.stderr.write(warning + "\n"),
    );
    socket.on("message", (raw) => {
      let message: TerminalEvent;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        fail();
        return;
      }
      if (message.id === initId && !message.method) {
        if (message.error)
          return ready.reject(new Error("Terminal initialization failed"));
        socket.send(JSON.stringify({ method: "initialized" }));
        ready.resolve();
        return;
      }
      reports.receive(message);
    });
    socket.send(
      JSON.stringify({
        method: "initialize",
        id: initId,
        params: {
          capabilities: { experimentalApi: true },
          clientInfo: { name: "onepm_activity", version: "1.0.0" },
        },
      }),
    );
    const timeout = setTimeout(
      () => ready.reject(new Error("Terminal timed out")),
      RPC_TIMEOUT_MS,
    );
    try {
      await ready.promise;
    } finally {
      clearTimeout(timeout);
    }
    terminal = spawn("codex", ["--remote", address], {
      cwd,
      env,
      stdio: "inherit",
    });
    terminal.once("error", fail);
    terminal.once("exit", finish);
    return { close, report: reports.report };
  } catch (error) {
    close();
    throw error;
  }
};
