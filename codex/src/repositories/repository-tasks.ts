import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_FILE_MODE,
  REPOSITORY_TASKS_FILE,
} from "../constants/index.ts";
import type { RepositoryTask } from "../types/index.ts";

// What the bridge itself did for each task. It sits in the state directory,
// which workers can't read or write.
export const createRepositoryTasks = (profile: string) => {
  const file = join(profile, "state", REPOSITORY_TASKS_FILE);
  const read = (): Record<string, RepositoryTask> => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return {};
      throw error;
    }
  };
  return {
    get: (taskId: string): RepositoryTask => {
      const tasks = read();
      return Object.hasOwn(tasks, taskId) ? tasks[taskId] : {};
    },
    update: (taskId: string, change: RepositoryTask) => {
      const tasks = new Map(Object.entries(read()));
      tasks.set(taskId, { ...tasks.get(taskId), ...change });
      const next = file + ".tmp";
      writeFileSync(next, JSON.stringify(Object.fromEntries(tasks)), {
        mode: PRIVATE_FILE_MODE,
      });
      renameSync(next, file);
    },
  };
};
