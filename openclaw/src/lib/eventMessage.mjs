import {
  AGENT_ACTOR_SOURCE,
  ALLOW_EVERYONE,
  EVENT_KINDS,
  NO_LONGER_YOURS,
  PERSON_ACTOR_KIND,
  PULL_REQUEST_ACTION_TEXT,
  TRIGGER_KINDS,
  TRIGGER_SENDER_ID,
  TRIGGER_SENDER_NAME,
  TRIGGER_SOURCE,
} from "../constants/onepm.mjs";
import { flatLine, oneLine } from "./oneLine.mjs";

const MENTION_TAG = /<kaneo-mention\b([^>]*)>([\s\S]*?)<\/kaneo-mention>/gi;
const LABEL_ATTRIBUTE = /\blabel="([^"]*)"/i;

const LINE_BREAK_TAGS = /<br\s*\/?>|<\/(p|div|li|h[1-6]|blockquote|pre)>/gi;
const ANY_TAG = /<[^>]+>/g;
const ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};
const ENTITY = /&(amp|lt|gt|quot|#39|nbsp);/g;

// Comments come from the editor as HTML (or Markdown) with mention tags:
// show mentions as @name, block ends as line breaks, and drop other tags.
export const readableText = (content) =>
  (content ?? "")
    .replace(MENTION_TAG, (_tag, attributes, inner) => {
      const label = LABEL_ATTRIBUTE.exec(attributes)?.[1] ?? inner.trim();
      if (!label) return "@someone";
      return label.startsWith("@") ? label : `@${label}`;
    })
    .replace(LINE_BREAK_TAGS, "\n")
    .replace(ANY_TAG, "")
    .replace(ENTITY, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const taskKeyOf = (projectSlug, number) =>
  projectSlug && Number.isInteger(number)
    ? `${projectSlug.toUpperCase()}-${number}`
    : null;

// An event OnePM sent itself: a status or pull request trigger an admin set
// on a task assigned to the agent, or the task was taken from it.
export const isTriggerEvent = (event) =>
  event?.actorSource === TRIGGER_SOURCE && TRIGGER_KINDS.includes(event.kind);

// A task the agent had was assigned to someone else or left unassigned, as
// OnePM said.
export const isReassigned = (event) =>
  isTriggerEvent(event) && event.kind === EVENT_KINDS.reassigned;

// Whether the event asks the agent something. finished/unassigned and other
// kinds don't, and neither does anything the agent did itself. A trigger may
// have no actor: an integration or a merge caused it.
export const isRequest = (event, selfId) =>
  Object.values(EVENT_KINDS).includes(event?.kind) &&
  (isTriggerEvent(event) || Boolean(event.actorId)) &&
  event.actorId !== selfId &&
  Boolean(event.taskId);

// Whether an event names the agent's owner for something the owner didn't
// do in person: another agent of theirs, acting with its own key, as older
// OnePM servers reported it. The owner's place on allowFrom is only theirs.
export const borrowsOwner = (event, ownerId) =>
  Boolean(ownerId) &&
  event?.actorId === ownerId &&
  (event.actorKind
    ? event.actorKind !== PERSON_ACTOR_KIND
    : event.actorSource === AGENT_ACTOR_SOURCE);

// Who OpenClaw's ingress sees as the sender, and the gates it applies. A
// trigger is from OnePM, so no allowlist or mention gate stands in its way.
export const ingressPolicy = (account, event) =>
  isTriggerEvent(event)
    ? {
        senderId: TRIGGER_SENDER_ID,
        allowFrom: [ALLOW_EVERYONE],
        requireMention: false,
      }
    : {
        senderId: event.actorId,
        allowFrom: account.allowFrom,
        requireMention: account.requireMention,
      };

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const mentionsAgent = (text, self) => {
  if (!text || !self) return false;
  if (self.id && text.includes(`<kaneo-mention id="${self.id}"`)) return true;
  return (
    Boolean(self.handle) &&
    new RegExp(`(^|[^\\w@])@${escapeRegExp(self.handle)}\\b`, "i").test(text)
  );
};

// A mention or an assignment always addresses the agent; a comment only
// when it mentions it or its task is assigned to it. OpenClaw's requireMention gate reads this.
export const addressesAgent = (event, text, self, onOwnTask = false) =>
  onOwnTask ||
  isTriggerEvent(event) ||
  event.kind === EVENT_KINDS.mention ||
  event.kind === EVENT_KINDS.assignment ||
  mentionsAgent(text, self);

const ACTION_BY_KIND = {
  [EVENT_KINDS.mention]: "mentioned you",
  [EVENT_KINDS.assignment]: "assigned this task to you",
  [EVENT_KINDS.comment]: "commented",
};

// The title is written by workspace members and also names the chat: it
// may not add a line.
export const taskLabel = (event, details) =>
  [details.taskKey && `[${details.taskKey}]`, flatLine(details.taskTitle)]
    .filter(Boolean)
    .join(" ") || `Task ${event.taskId}`;

// A trigger skips the allowlist: names in it are kept to one short line.
const statusLines = (event, actorName) => {
  const { from, to } = event.status ?? {};
  const target = oneLine(to) || "another status";
  const origin = oneLine(from);
  const route = origin ? `from ${origin} to ${target}` : `to ${target}`;
  const actor = oneLine(actorName);
  return [actor ? `${actor} moved it ${route}.` : `It moved ${route}.`];
};

// Only what OnePM knows. A trigger skips the allowlist, so the title and
// branch an older server sent (written by whoever opened the pull request)
// are never shown.
const pullRequestLines = ({ pullRequest }) => {
  if (!pullRequest) return ["A linked pull request changed."];
  const where = pullRequest.repository ? ` (${pullRequest.repository})` : "";
  const what =
    PULL_REQUEST_ACTION_TEXT[pullRequest.action] ?? pullRequest.action;
  return [
    `Pull request #${pullRequest.number}${where} ${what}.`,
    pullRequest.url,
  ].filter(Boolean);
};

// The task is no longer the agent's: say so plainly, so its work there
// stops. Names are written by workspace members and this notice skips the
// allowlist: each is kept to one short, quoted line.
const quotedName = (name) => `"${oneLine(name).replaceAll('"', "'")}"`;

const reassignedLines = ({ assignee }, actorName) => {
  const to = assignee ? quotedName(assignee.name ?? assignee.id) : null;
  const actor = oneLine(actorName) ? quotedName(actorName) : null;
  const moved = actor
    ? `${actor} ${to ? `assigned it to ${to}` : "removed you as its assignee"}.`
    : `It was ${to ? `assigned to ${to}` : "left unassigned"}.`;
  return [moved, NO_LONGER_YOURS];
};

const linesOf = (event, details) => {
  if (event.kind === EVENT_KINDS.status) {
    return statusLines(event, details.actorName);
  }
  if (event.kind === EVENT_KINDS.pullRequest) return pullRequestLines(event);
  if (event.kind === EVENT_KINDS.reassigned) {
    return reassignedLines(event, details.actorName);
  }
  const who = oneLine(details.actorName) || event.actorId || "Someone";
  const text = readableText(details.text);
  return [
    `${who} ${ACTION_BY_KIND[event.kind] ?? event.kind}${text ? ":" : "."}`,
    ...(text ? ["", text] : []),
  ];
};

// details: { taskKey, taskTitle, actorName, text } as far as they're known.
// Status, pull request and reassigned events also carry `status`,
// `pullRequest` or `assignee`.
// Returns the message body OpenClaw gives the agent, plus the facts its
// context needs.
export const formatEvent = (event, details) => {
  const label = taskLabel(event, details);
  const body = [label, ...linesOf(event, details)].join("\n");
  const createdAt = Date.parse(event.createdAt ?? "");
  const trigger = isTriggerEvent(event);
  return {
    body,
    chatId: event.taskId,
    chatLabel: label,
    senderId: trigger ? TRIGGER_SENDER_ID : event.actorId,
    senderName: trigger
      ? TRIGGER_SENDER_NAME
      : oneLine(details.actorName) || null,
    messageId: String(event.id),
    timestamp: Number.isFinite(createdAt) ? createdAt : Date.now(),
  };
};

// One comment holds at most `limit` characters; split longer replies at a
// paragraph or line break where one is close enough.
export const splitReply = (text, limit) => {
  const parts = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const breakAt = Math.max(
      window.lastIndexOf("\n\n"),
      window.lastIndexOf("\n"),
    );
    const cut = breakAt > limit / 2 ? breakAt : limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
};
