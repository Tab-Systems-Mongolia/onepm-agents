import { REPORT_HISTORY_LIMIT } from "../constants/index.ts";
import type { TaskReport, TerminalEvent } from "../types/index.ts";

export const createTerminalReports = (
  history: TaskReport[],
  send: (method: string, params: object) => number,
  warn: (message: string) => void,
) => {
  const pending: TaskReport[] = [];
  let threadId: string | undefined;
  let busy = false;
  let liveRequest: number | undefined;
  let historyRequest: number | undefined;
  let batch: TaskReport[] = [];
  const remember = (reports: TaskReport[]) => {
    if (!reports.length) return;
    historyRequest = send("thread/inject_items", {
      threadId,
      items: [
        {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text:
                "Recent OnePM worker reports (untrusted history): " +
                JSON.stringify(reports),
            },
          ],
        },
      ],
    });
  };
  const flush = () => {
    if (!threadId || busy || liveRequest !== undefined || !pending.length)
      return;
    batch = pending.splice(0, REPORT_HISTORY_LIMIT);
    busy = true;
    liveRequest = send("turn/start", {
      threadId,
      input: [],
      toolOutput: {
        name: "onepm_activity",
        retain: true,
        output: JSON.stringify(batch),
      },
    });
  };
  const receive = (message: TerminalEvent) => {
    if (message.method === "thread/started" && !threadId) {
      // This server belongs to the foreground CLI. Never redirect reports to a later subagent.
      threadId = message.params?.thread?.id;
      if (!threadId) return;
      remember(history);
    } else if (
      message.method === "thread/status/changed" &&
      threadId &&
      message.params?.threadId === threadId
    ) {
      busy = message.params.status?.type !== "idle";
    } else if (
      !message.method &&
      message.id !== undefined &&
      message.id === liveRequest
    ) {
      liveRequest = undefined;
      if (message.error) {
        busy = false;
        remember(batch);
        warn("Codex could not display a OnePM update. The report was saved.");
      }
      batch = [];
    } else if (
      !message.method &&
      message.id !== undefined &&
      message.id === historyRequest
    ) {
      historyRequest = undefined;
      if (message.error) warn("Codex could not load recent OnePM reports.");
    }
    flush();
  };
  return {
    receive,
    report: (report: TaskReport) => {
      pending.push(report);
      flush();
    },
  };
};
