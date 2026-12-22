export type RepositoryConfig = {
  projectId: string;
  repository: string;
  assigners: string[];
  baseBranches: string[];
  setup: string[][];
};
export type RepositoryPull = {
  repository: string;
  branch: string;
  number: number;
};
export type RepositoryTask = {
  base?: { branch: string; actorId: string };
  pull?: RepositoryPull;
};
export type Exec = (
  command: string[],
  cwd: string,
  timeoutMs: number,
) => Promise<{ exitCode: number }>;
export type RepositoryJob = {
  cwd: string;
  // Told to the worker ahead of the request.
  context?: string;
  // How the reply introduces the link `publish` returns.
  label?: string;
  setup?: (exec: Exec) => Promise<void>;
  publish: (allowed: () => boolean) => Promise<string>;
};
export type FileIdentity = { dev: number; ino: number };
export type SnapshotLimits = {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxEntries: number;
  deadlineMs: number;
  chunkBytes: number;
};
