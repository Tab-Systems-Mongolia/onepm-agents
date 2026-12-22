import type { Exec, RepositoryJob } from "./repository.ts";

export type Sender = {
  actorId?: string | null;
  actorKind?: string;
  actorSource?: string;
  kind: string;
  // Set when OnePM Assistant wrote the words for the actor.
  via?: string;
};
export type EventIdentity = Sender & { sequence: number };
export type Delivery = {
  content: string;
  meta: { chat_id?: string; task_key?: string };
};
// What the feed knew about the event before formatting it.
export type DeliveryDetails = { text?: string | null };
export type TaskReport = {
  ticket: string;
  outcome: string;
  finishedAt: string;
};
export type QueuedEvent = {
  sequence: number;
  sender?: Sender;
  taskKey?: string;
  chatId: string;
  content: string;
  // Target branches named in the comment itself, outside quotes and code.
  bases?: string[];
  inFlight?: boolean;
};
export type Reply = {
  chatId: string;
  text: string;
  attempts?: number;
  retryAt?: number;
};
export type InboxState = {
  reports?: TaskReport[];
  threads: Record<string, string>;
  events: QueuedEvent[];
  replies: Reply[];
  lastSequence: number;
};
export interface Inbox {
  reports(): TaskReport[];
  legacyTasks(): string[];
  restore(reports: TaskReport[]): void;
  markInFlight(sequence: number, inFlight: boolean): void;
  thread(chatId: string): string | null;
  remember(chatId: string, threadId: string): void;
  events(): QueuedEvent[];
  replies(): Reply[];
  enqueue(event: QueuedEvent): void;
  finish(chatId: string, delivered: Set<number>, parts: string[]): void;
  acknowledgeReply(reply: Reply): void;
  deferReply(reply: Reply): void;
}
export interface TurnServer {
  openThread(prior: string | null, repository?: string): Promise<string>;
  startTurn(
    thread: string,
    text: string,
    onStarted?: () => void,
  ): Promise<string>;
  steer(thread: string, text: string): Promise<boolean>;
  exec?: Exec;
}
export type Slot = {
  server?: TurnServer;
  threadId?: string;
  delivered: Set<number>;
  steer?: Promise<void>;
  finishing?: boolean;
  isolated?: boolean;
};
export type SchedulerDeps = {
  prepareJob?: (event: QueuedEvent) => Promise<RepositoryJob | undefined>;
  needsJob?: (event: QueuedEvent) => boolean;
  canDeliver: (event: QueuedEvent) => boolean;
  inbox: Inbox;
  getServer: () => Promise<TurnServer>;
  client: {
    postComment(id: string, text: string): Promise<unknown>;
    messageAgent(id: string, text: string): Promise<unknown>;
  };
  busy: {
    typingFor(id: string): {
      start(): Promise<unknown>;
      stop(): Promise<unknown>;
      keepaliveIntervalMs: number;
      onStartError?: (error: unknown) => void;
    } | null;
  };
  secrets?: (string | undefined)[];
  log: (message: string) => void;
};

export interface ReportClient {
  task(id: string): Promise<{ number: number }>;
  comments(id: string): Promise<
    Array<{
      taskId: string;
      userId: string;
      content: string;
      createdAt: string;
      onBehalfOfId?: string | null;
    }>
  >;
}

export type ConnectOptions = {
  root?: string;
  readKey?: () => Promise<string>;
  agentId?: string;
};
