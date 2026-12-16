import { peerOfChat } from "../../../claude-code/src/lib/agentChat.mjs";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  FAILED_TURN,
  RETRY_BASE_MS,
  MAX_RETRY_MS,
  PRIVATE_FILE_MODE,
  REPORT_HISTORY_LIMIT,
  REPORT_LENGTH,
} from "../constants/index.ts";
import type { InboxState, Inbox, TaskReport } from "../types/index.ts";

export const createInbox = (
  dir: string,
  notify?: (report: TaskReport) => void,
): Inbox => {
  const path = join(dir, "inbox.json");
  let saved: InboxState = {
    threads: {},
    events: [],
    replies: [],
    lastSequence: 0,
  };
  try {
    saved = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }

  const save = (next: InboxState) => {
    writeFileSync(path + ".tmp", JSON.stringify(next), {
      mode: PRIVATE_FILE_MODE,
    });
    renameSync(path + ".tmp", path);
    saved = next;
  };

  // A turn may have performed writes through MCP before the process exited.
  const interrupted = new Set(
    saved.events.filter((event) => event.inFlight).map((event) => event.chatId),
  );
  if (interrupted.size) {
    save({
      ...saved,
      events: saved.events.filter((event) => !event.inFlight),
      replies: [
        ...saved.replies,
        ...Array.from(interrupted)
          .filter((chatId) => !peerOfChat(chatId))
          .map((chatId) => ({ chatId, text: FAILED_TURN })),
      ],
    });
  }

  return {
    markInFlight: (sequence, inFlight) =>
      save({
        ...saved,
        events: saved.events.map((event) =>
          event.sequence === sequence ? { ...event, inFlight } : event,
        ),
      }),
    thread: (chatId) =>
      Object.hasOwn(saved.threads, chatId) ? saved.threads[chatId] : null,
    remember: (chatId, threadId) =>
      save({ ...saved, threads: { ...saved.threads, [chatId]: threadId } }),
    reports: () => saved.reports ?? [],
    legacyTasks: () => (saved.reports ? [] : Object.keys(saved.threads)),
    restore: (reports) => {
      if (!saved.reports && reports.length) save({ ...saved, reports });
    },
    events: () => saved.events,
    replies: () => saved.replies,
    enqueue: (event) => {
      if (event.sequence <= saved.lastSequence) return;
      save({
        ...saved,
        lastSequence: event.sequence,
        events: [...saved.events, event],
      });
    },
    finish: (chatId, delivered, parts) => {
      const source = saved.events.find(
        (event) => event.chatId === chatId && delivered.has(event.sequence),
      );
      // Only the masked final reply crosses into private chat. Never copy raw events or peer messages.
      const report =
        source && !peerOfChat(chatId) && parts.length
          ? {
              ticket: source.taskKey || chatId,
              outcome: parts.join("\n").slice(0, REPORT_LENGTH),
              finishedAt: new Date().toISOString(),
            }
          : undefined;
      save({
        ...saved,
        reports: report
          ? [...(saved.reports ?? []), report].slice(-REPORT_HISTORY_LIMIT)
          : saved.reports,
        events: saved.events.filter((event) => !delivered.has(event.sequence)),
        replies: [...saved.replies, ...parts.map((text) => ({ chatId, text }))],
      });
      if (report && notify) queueMicrotask(() => notify(report));
    },
    acknowledgeReply: (reply) =>
      save({
        ...saved,
        replies: saved.replies.filter((item) => item !== reply),
      }),
    deferReply: (reply) => {
      const attempts = reply.attempts ?? 0;
      const retryAt =
        Date.now() + Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** attempts);
      save({
        ...saved,
        replies: saved.replies.map((item) =>
          item === reply ? { ...reply, attempts: attempts + 1, retryAt } : item,
        ),
      });
    },
  };
};
