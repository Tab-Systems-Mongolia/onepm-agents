export type ServerOptions = {
  command?: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  codeMode?: () => boolean;
  turnTimeoutMs?: number;
  rpcTimeoutMs?: number;
};
export type ActiveTurn = PromiseWithResolvers<string> & {
  id?: string;
  finished?: boolean;
  final?: string;
  unclassified?: string;
};
export type PendingRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};
type ThreadResponse = {
  thread: { id: string };
  activePermissionProfile?: { id: string } | null;
  sandbox: { type: string };
};
export type ServerResponses = {
  initialize: unknown;
  "thread/start": ThreadResponse;
  "thread/resume": ThreadResponse;
  "turn/start": { turn: { id: string } };
  "turn/interrupt": unknown;
  "turn/steer": unknown;
  "command/exec": { exitCode: number };
};
export type ServerMessage = {
  id?: number;
  method?: string;
  result?: unknown;
  error?: { code: number; message?: string };
  params: {
    threadId: string;
    turnId: string;
    turn: { id: string; status: string };
    item: { type: string; phase?: string; text: string };
  };
};

export type TerminalEvent = {
  id?: number;
  error?: unknown;
  method?: string;
  params?: {
    thread?: { id: string };
    threadId?: string;
    status?: { type: string };
  };
};
