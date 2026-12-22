import { peerOfChat } from "../../../claude-code/src/lib/agentChat.mjs";
import type {
  Delivery,
  DeliveryDetails,
  EventIdentity,
  QueuedEvent,
} from "../types/index.ts";
import { requestedBases } from "./branches.ts";

// The inbox entry for a delivered event. Target branches are read from the
// comment as sent, never from the formatted text, where quotes are flattened
// and the task title sits alongside.
export const queuedEvent = (
  { content, meta }: Delivery,
  event: EventIdentity,
  details?: DeliveryDetails,
): QueuedEvent | undefined => {
  if (!meta.chat_id) return;
  const peer = peerOfChat(meta.chat_id);
  const bases = peer ? [] : requestedBases(details?.text);
  return {
    sequence: event.sequence,
    sender: {
      actorId: event.actorId,
      actorKind: event.actorKind,
      actorSource: event.actorSource,
      kind: event.kind,
      via: event.via,
    },
    chatId: meta.chat_id,
    taskKey: meta.task_key,
    content: peer ? content : `OnePM taskId: ${meta.chat_id}\n${content}`,
    ...(bases.length ? { bases } : {}),
  };
};
