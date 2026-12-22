import { readdir } from "node:fs/promises";
import { join } from "node:path";

// The first `.git` file, folder or link at or below `root`, if any. Links are
// never followed, and the name is compared case-insensitively as macOS does.
export const findNestedGit = async (root: string) => {
  const pending = [root];
  for (let directory = pending.pop(); directory; directory = pending.pop()) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name.toLowerCase() === ".git") return path;
      if (entry.isDirectory()) pending.push(path);
    }
  }
};
