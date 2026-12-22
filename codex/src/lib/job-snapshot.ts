import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  statSync,
  symlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import {
  COPY_CHUNK_BYTES,
  EXECUTABLE_BIT,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
} from "../constants/index.ts";
import type { FileIdentity as Identity } from "../types/index.ts";
import { JobRefusal } from "./job-refusal.ts";

const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

const refuse = (path: string, why: string) => {
  throw new JobRefusal(
    `The checkout has ${why} at ${path || "its root"}, so I left it alone.`,
  );
};

const copyFile = (name: string, expected: Stats, target: string) => {
  const source = openSync(
    name,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(source);
    if (!opened.isFile() || !same(opened, expected) || opened.nlink !== 1)
      return false;
    const destination = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      // Git only records whether a file is executable.
      opened.mode & EXECUTABLE_BIT
        ? PRIVATE_FILE_MODE | EXECUTABLE_BIT
        : PRIVATE_FILE_MODE,
    );
    try {
      const buffer = Buffer.alloc(COPY_CHUNK_BYTES);
      for (let read; (read = readSync(source, buffer)) > 0; )
        writeSync(destination, buffer, 0, read);
    } finally {
      closeSync(destination);
    }
    return true;
  } finally {
    closeSync(source);
  }
};

// Copies the worker's checkout into `target`, which no sandbox can reach, so
// host Git reads files nothing can change any more. Nothing is followed:
// every directory is entered by changing into it and checking that it is the
// one listed, so a path swapped for a link meanwhile is noticed, and files
// are opened without following links. Links are copied as links and only
// when they stay inside the tree. A `.git` entry, a hard link or any other
// kind of file refuses the job. Runs synchronously and restores the working
// directory, so no other code runs while it is changed.
export const snapshotCheckout = (
  root: string,
  rootIdentity: Identity,
  target: string,
  skipDirectory: (path: string) => boolean,
) => {
  const current = lstatSync(root);
  if (!current.isDirectory() || !same(current, rootIdentity))
    refuse("", "been replaced");
  const original = process.cwd();
  const pending: { path: string; identity: Identity }[] = [
    { path: "", identity: rootIdentity },
  ];
  try {
    for (let next = pending.pop(); next; next = pending.pop()) {
      const { path, identity } = next;
      process.chdir(join(root, path));
      if (!same(statSync("."), identity)) refuse(path, "been replaced");
      for (const name of readdirSync(".")) {
        const relative = path ? path + "/" + name : name;
        if (name.toLowerCase() === ".git")
          refuse(relative, "a nested Git repository");
        const entry = lstatSync(name);
        const destination = join(target, relative);
        if (entry.isDirectory()) {
          if (skipDirectory(relative)) continue;
          mkdirSync(destination, { mode: PRIVATE_DIR_MODE });
          pending.push({ path: relative, identity: entry });
        } else if (entry.isSymbolicLink()) {
          const link = readlinkSync(name);
          const resolved = normalize(join(path, link));
          if (
            isAbsolute(link) ||
            resolved === ".." ||
            resolved.startsWith(".." + sep)
          )
            refuse(relative, "a link that leaves the checkout");
          symlinkSync(link, destination);
        } else if (entry.isFile()) {
          if (!copyFile(name, entry, destination))
            refuse(relative, "a file that changed or is hard-linked");
        } else refuse(relative, "a device, socket or pipe");
      }
    }
  } finally {
    process.chdir(original);
  }
};
