import {
  FAILED_TURN,
  DEFAULT_TASK_LIMIT,
  HTTP_BAD_REQUEST,
  HTTP_SERVER_ERROR,
  HTTP_RATE_LIMIT,
} from "../constants/index.ts";
import { JobRefusal } from "../lib/index.ts";
import { validTaskLimit } from "../repositories/index.ts";
import type { SchedulerDeps, Slot, QueuedEvent } from "../types/index.ts";
import {
  AGENT_MESSAGE_MAX_LENGTH,
  COMMENT_MAX_LENGTH,
} from "../../../claude-code/src/constants/onepm.mjs";
import { peerOfChat } from "../../../claude-code/src/lib/agentChat.mjs";
import { splitReply } from "../../../claude-code/src/lib/eventMessage.mjs";
import { maskSecrets } from "../../../claude-code/src/lib/maskSecrets.mjs";

export const createScheduler = ({
  inbox,
  prepareJob,
  needsJob,
  canDeliver,
  getServer,
  client,
  busy,
  secrets,
  log,
}: SchedulerDeps) => {
  let limit: number = DEFAULT_TASK_LIMIT;
  const active = new Map<string, Slot>();
  const posting = new Set<string>();
  let stopped = false;

  const postConversation = async (chatId: string) => {
    if (posting.has(chatId) || stopped) return;
    posting.add(chatId);
    try {
      while (!stopped) {
        const reply = inbox.replies().find((item) => item.chatId === chatId);
        if (!reply || (reply.retryAt ?? 0) > Date.now()) return;
        const peer = peerOfChat(chatId);
        try {
          if (peer) await client.messageAgent(peer, reply.text);
          else await client.postComment(chatId, reply.text);
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              "status" in error &&
              typeof error.status === "number" &&
              error.status >= HTTP_BAD_REQUEST &&
              error.status < HTTP_SERVER_ERROR &&
              error.status !== HTTP_RATE_LIMIT
            )
          ) {
            inbox.deferReply(reply);
            log("OnePM reply could not be posted; it will be retried");
            return;
          }
          log("OnePM rejected a reply with HTTP " + error.status);
        }
        inbox.acknowledgeReply(reply);
      }
    } finally {
      posting.delete(chatId);
    }
  };

  const postReplies = () => {
    for (const chatId of new Set(
      inbox.replies().map((reply) => reply.chatId),
    )) {
      void postConversation(chatId).catch(() =>
        log("Could not save OnePM reply state"),
      );
    }
  };

  const checkSender = (event: QueuedEvent) => {
    if (canDeliver(event)) return true;
    inbox.finish(event.chatId, new Set([event.sequence]), []);
    log("Skipped queued OnePM event without a currently authorized sender");
    return false;
  };

  const run = async (event: QueuedEvent, slot: Slot) => {
    const { chatId, content } = event;
    const peer = peerOfChat(chatId);
    const typing = peer ? null : busy.typingFor(chatId);
    let busyRequest: Promise<unknown> = Promise.resolve();
    const mark = () => {
      busyRequest = busyRequest
        .then(() => typing?.start())
        .catch(typing?.onStartError);
    };
    let timer;
    try {
      const server = await getServer();
      if (stopped) return;
      slot.server = server;
      const job = peer ? undefined : await prepareJob?.(event);
      if (stopped || !checkSender(event)) return;
      slot.isolated = !!job;
      slot.threadId = await server.openThread(
        job ? null : inbox.thread(chatId),
        job?.cwd,
      );
      if (stopped || !checkSender(event)) return;
      if (!job) inbox.remember(chatId, slot.threadId);
      if (typing) {
        mark();
        timer = setInterval(mark, typing.keepaliveIntervalMs);
      }
      if (job?.setup) {
        if (!server.exec) throw new Error("Workspace setup is unavailable");
        await job.setup(server.exec);
        if (stopped || !checkSender(event)) return;
      }
      // A second event may already be queued before the turn has an ID.
      inbox.markInFlight(event.sequence, true);
      let final = await server.startTurn(
        slot.threadId,
        job?.context ? `${job.context}\n\n${content}` : content,
        pump,
      );
      slot.finishing = true;
      await slot.steer;
      if (job && final.trimEnd().endsWith("\nREADY_FOR_PR")) {
        final = final.trimEnd().slice(0, -"READY_FOR_PR".length);
        try {
          const url = await job.publish(() => !stopped && canDeliver(event));
          final += (job.label ?? "Draft PR: ") + url;
        } catch (error) {
          final +=
            error instanceof JobRefusal
              ? error.message
              : "Draft PR publication could not be confirmed. Check the retained local job and remote branch before retrying.";
        }
      }
      const parts =
        peer && final.trim() === "NO_REPLY"
          ? []
          : splitReply(
              maskSecrets(final, secrets),
              peer ? AGENT_MESSAGE_MAX_LENGTH : COMMENT_MAX_LENGTH,
            );
      if (!stopped)
        inbox.finish(
          chatId,
          slot.delivered,
          parts.length || peer ? parts : [FAILED_TURN],
        );
    } catch (error) {
      slot.finishing = true;
      await slot.steer;
      // A turn may already have performed writes through MCP. Leave a fresh
      // event to the sender rather than replaying a failed turn automatically.
      if (!stopped) {
        inbox.finish(
          chatId,
          slot.delivered,
          peer
            ? []
            : [error instanceof JobRefusal ? error.message : FAILED_TURN],
        );
        log(`Codex could not complete the turn for ${chatId}`);
      }
    } finally {
      clearInterval(timer);
      await busyRequest;
      if (typing && timer) await typing.stop().catch(typing?.onStartError);
      active.delete(chatId);
      void postReplies();
    }
  };

  const dispatch = (event: QueuedEvent) => {
    const existing = active.get(event.chatId);
    if (existing) {
      if (
        existing.isolated ||
        existing.finishing ||
        existing.steer ||
        !existing.threadId ||
        !existing.server ||
        existing.delivered.has(event.sequence) ||
        // It waits for the turn to end and then starts as a job.
        needsJob?.(event) ||
        !checkSender(event)
      )
        return;
      inbox.markInFlight(event.sequence, true);
      existing.steer = existing.server
        .steer(existing.threadId, event.content)
        .then((accepted) => {
          if (stopped) return;
          if (accepted) existing.delivered.add(event.sequence);
          else inbox.markInFlight(event.sequence, false);
        })
        .catch(() => {
          if (stopped) return;
          // Delivery is ambiguous if the steer response was lost.
          inbox.finish(
            event.chatId,
            new Set([event.sequence]),
            peerOfChat(event.chatId) ? [] : [FAILED_TURN],
          );
          log("Codex could not confirm receipt of a follow-up");
        })
        .finally(() => {
          delete existing.steer;
          // A rejected follow-up stays queued until start or completion.
          if (existing.delivered.has(event.sequence)) pump();
        });
    } else if (active.size < limit && checkSender(event)) {
      const slot = { delivered: new Set([event.sequence]) };
      active.set(event.chatId, slot);
      void run(event, slot)
        .then(pump)
        .catch(() => log("Could not save Codex turn state"));
    }
  };

  const pump = () => {
    if (stopped) return;
    for (const event of inbox.events()) dispatch(event);
  };

  return {
    setLimit: (next: number) => {
      if (!validTaskLimit(next) || limit === next) return;
      limit = next;
      void pump();
    },
    wake: () => {
      void pump();
      void postReplies();
    },
    stop: () => {
      stopped = true;
    },
  };
};
