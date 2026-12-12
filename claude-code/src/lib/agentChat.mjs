import { AGENT_CHAT_PREFIX } from "../constants/onepm.mjs";

// A conversation with another agent (ONEPM-293) has no task: its chat_id is
// the prefix and that agent's id, so a reply goes back to it.
export const agentChatId = (agentId) => `${AGENT_CHAT_PREFIX}${agentId}`;

// The other agent's id for an agent conversation's chat_id, null for a task.
export const peerOfChat = (chatId) =>
  typeof chatId === "string" && chatId.startsWith(AGENT_CHAT_PREFIX)
    ? chatId.slice(AGENT_CHAT_PREFIX.length) || null
    : null;

// Where an event belongs: its task, or the conversation with its sender.
export const chatIdOf = (event) =>
  event.taskId ?? (event.actorId ? agentChatId(event.actorId) : null);
