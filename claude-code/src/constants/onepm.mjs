// What the OnePM server expects from an agent connection.

export const ENV_URL = "ONEPM_URL";
// The hosted OnePM. ONEPM_URL is only needed for a self-hosted instance.
export const DEFAULT_ONEPM_URL = "https://onepm.tabsystems.tech";
export const ENV_AGENT_KEY = "ONEPM_AGENT_KEY";
export const ENV_STATE_DIR = "ONEPM_STATE_DIR";
// The agent profile a session runs as. Without it (or ONEPM_STATE_DIR) the
// plugin stays idle, so ordinary sessions don't take over the agent.
export const ENV_AGENT_PROFILE = "ONEPM_AGENT";
// A profile name is a directory name: an agent's OnePM handle fits.
export const PROFILE_NAME_PATTERN = /^[a-z0-9_-]{1,40}$/;

// Each profile keeps its state in a directory of its own under this one.
export const STATE_DIR_PARTS = [".claude", "channels", "onepm"];
export const ENV_FILE_NAME = ".env";
export const ACCESS_FILE_NAME = "access.json";
export const CURSOR_FILE_NAME = "cursor.json";
export const DROPPED_FILE_NAME = "dropped.json";
export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIR_MODE = 0o700;

export const API_KEY_HEADER = "x-api-key";
// OnePM's MCP endpoint, which takes the agent key as a Bearer token and holds
// every tool call to the key's project and scopes.
export const MCP_PATH = "/api/mcp";
export const MCP_CLIENT_NAME = "onepm-channel";
// How long the server waits for the project summary before it starts
// without one, and for a connection to OnePM's tools.
export const PROJECT_CONTEXT_TIMEOUT_MS = 3000;
export const REMOTE_CONNECT_TIMEOUT_MS = 5000;
// After a failed connection, OnePM's tools are tried again no sooner than
// this, on the next tool list or call.
export const REMOTE_RETRY_MS = 30_000;
export const AGENT_SOCKET_PATH = "/api/ws/agent";
export const AGENT_EVENT_MESSAGE = "AGENT_EVENT";
// The server closes an older connection with this code when a newer one
// takes over the same agent key (it also broadcasts AGENT_CONNECTION_REPLACED,
// which the new connection gets too, so the code is what counts).
export const AGENT_REPLACED_CLOSE_CODE = 4409;
export const SOCKET_KEEPALIVE_MESSAGE = '{"type":"ping"}';
export const SOCKET_KEEPALIVE_MS = 30_000;
export const RECONNECT_MIN_MS = 5000;
export const RECONNECT_MAX_MS = 60_000;
// Sent with each connection, the same for one plugin process, so OnePM never
// treats this process's own reconnect as another one taking over.
export const AGENT_CLIENT_HEADER = "x-onepm-client";
// After another connection took over, try once more after this long: the
// takeover may have been a server switch. Taken over again, stay offline.
export const REPLACED_RETRY_MS = 600_000;
// Events are read again on this interval in case a wake ping was missed.
export const POLL_MS = 120_000;
export const SELF_RETRY_MS = 15_000;

export const RATE_LIMITED_STATUS = 429;
export const NOT_FOUND_STATUS = 404;
// While Claude works on an event, OnePM shows the agent replying on its task.
// The server forgets it 30 seconds after the last call, so it is refreshed
// more often than that, until the reply is posted or a turn has surely ended.
export const BUSY_REFRESH_MS = 15_000;
export const BUSY_MAX_MS = 600_000;
// A delivered event marks its task only briefly: an agent that works on it
// says so (a working reply, set_working, a status move) and keeps the mark;
// one it won't answer clears soon instead of after BUSY_MAX_MS.
export const BUSY_DELIVERY_MAX_MS = 120_000;
// How long a task the agent says it works on stays busy without a new
// event or set_working call: long work, but a mark never outlives it for good.
export const BUSY_WORKING_MAX_MS = 7_200_000;
// Tasks the session works on at once, each with its own subagent and worktree.
export const MAX_PARALLEL_TASKS = 5;
// A task without a reply gives up its slot after this long.
export const TASK_SLOT_HOLD_MS = 1_800_000;
export const COMMENT_MAX_LENGTH = 10_000;
export const RECENT_COMMENTS = 20;
export const DROPPED_KEEP = 20;

export const EVENT_KINDS = {
  mention: "mention",
  assignment: "assignment",
  comment: "comment",
  status: "status",
  pullRequest: "pull_request",
  // The task was assigned to someone else, or left unassigned.
  reassigned: "reassigned",
  // Another agent of the same owner wrote to this one directly (ONEPM-293).
  agentMessage: "agent_message",
};
// Kinds OnePM sends itself: a trigger an admin set fired on a task assigned
// to the agent, or the task was taken from it. They come from OnePM, not a
// person, so no allowlist applies.
export const TRIGGER_KINDS = [
  EVENT_KINDS.status,
  EVENT_KINDS.pullRequest,
  EVENT_KINDS.reassigned,
];
export const TRIGGER_SOURCE = "trigger";
// A comment that reached the session gets this reaction from the agent, so
// its writer sees the agent has it (ONEPM-318).
export const SEEN_REACTION_EMOJI = "👀";
export const SEEN_REACTION_KINDS = [EVENT_KINDS.mention, EVENT_KINDS.comment];
// The chat_id of a conversation with another agent: this prefix and its id.
export const AGENT_CHAT_PREFIX = "agent:";
// What OnePM takes in one agent_message; a longer reply is sent in parts.
export const AGENT_MESSAGE_MAX_LENGTH = 4000;
// An event an agent caused with its own key. OnePM names the agent as the
// actor and sets actorKind; older servers named its owner instead.
export const AGENT_ACTOR_SOURCE = "agent";
export const PERSON_ACTOR_KIND = "person";
// OnePM Assistant, acting for the person who started its run.
export const ASSISTANT_ACTOR_KIND = "assistant";
// The channel's `via` for text OnePM Assistant wrote for its sender.
export const ASSISTANT_VIA = "assistant";
// What OnePM refuses in a reported allowlist: it takes named users only.
export const WILDCARD = "*";
// Who a trigger message is from when no person caused it.
export const TRIGGER_SENDER = "OnePM";
export const PULL_REQUEST_ACTION_TEXT = {
  opened: "was opened",
  merged: "was merged",
  closed: "was closed without merging",
};
