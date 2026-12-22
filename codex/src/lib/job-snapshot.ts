import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readlinkSync,
  readSync,
  statSync,
  symlinkSync,
  writeSync,
  type Stats,
} from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import {
  EXECUTABLE_BIT,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  SNAPSHOT_LIMITS,
} from "../constants/index.ts";
import type {
  FileIdentity as Identity,
  SnapshotLimits,
} from "../types/index.ts";
import { JobRefusal } from "./job-refusal.ts";

const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

const refuse = (path: string, why: string) => {
  throw new JobRefusal(
    `The checkout has ${why} at ${path || "its root"}, so I left it alone.`,
  );
};

type Budget = SnapshotLimits & {
  bytes: number;
  entries: number;
  until: number;
};

const spend = (budget: Budget, path: string, bytes = 0) => {
  budget.entries += 1;
  budget.bytes += bytes;
  if (budget.entries > budget.maxEntries)
    refuse(path, `more than ${budget.maxEntries} files and folders`);
  if (budget.bytes > budget.maxTotalBytes)
    refuse(path, `more than ${budget.maxTotalBytes} bytes in all`);
  if (Date.now() > budget.until)
    refuse(path, `too much to copy within ${budget.deadlineMs} ms`);
};

// At most the size the file had when opened; a file that changes meanwhile
// refuses the job rather than being copied half-written.
const copyFile = (
  name: string,
  relative: string,
  expected: Stats,
  target: string,
  budget: Budget,
) => {
  const source = openSync(
    name,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(source);
    if (!opened.isFile() || !same(opened, expected) || opened.nlink !== 1)
      refuse(relative, "a file that changed or is hard-linked");
    if (opened.size > budget.maxFileBytes)
      refuse(relative, `a file larger than ${budget.maxFileBytes} bytes`);
    spend(budget, relative, opened.size);
    const destination = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      // Git only records whether a file is executable.
      opened.mode & EXECUTABLE_BIT
        ? PRIVATE_FILE_MODE | EXECUTABLE_BIT
        : PRIVATE_FILE_MODE,
    );
    try {
      const buffer = Buffer.alloc(budget.chunkBytes);
      let copied = 0;
      while (copied < opened.size) {
        const read = readSync(
          source,
          buffer,
          0,
          Math.min(buffer.length, opened.size - copied),
          copied,
        );
        if (read === 0) break;
        writeSync(destination, buffer, 0, read);
        copied += read;
        if (Date.now() > budget.until)
          refuse(relative, `too much to copy within ${budget.deadlineMs} ms`);
      }
      if (
        copied !== opened.size ||
        readSync(source, buffer, 0, 1, copied) !== 0 ||
        fstatSync(source).size !== opened.size
      )
        refuse(relative, "a file that changed while it was copied");
    } finally {
      closeSync(destination);
    }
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
// kind of file refuses the job, and so does going past any of the limits.
// It stays synchronous on purpose: the working directory it changes is
// shared by the whole process, so no other code may run until it is
// restored. The limits bound how long that can take.
export const snapshotCheckout = (
  root: string,
  rootIdentity: Identity,
  target: string,
  skipDirectory: (path: string) => boolean,
  limits: SnapshotLimits = SNAPSHOT_LIMITS,
) => {
  const budget: Budget = {
    ...limits,
    bytes: 0,
    entries: 0,
    until: Date.now() + limits.deadlineMs,
  };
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
      const directory = opendirSync(".");
      try {
        // One entry at a time, so a huge folder stops at the limit.
        for (
          let dirent = directory.readSync();
          dirent;
          dirent = directory.readSync()
        ) {
          const name = dirent.name;
          const relative = path ? path + "/" + name : name;
          if (name.toLowerCase() === ".git")
            refuse(relative, "a nested Git repository");
          const entry = lstatSync(name);
          const destination = join(target, relative);
          if (entry.isDirectory()) {
            if (skipDirectory(relative)) continue;
            spend(budget, relative);
            mkdirSync(destination, { mode: PRIVATE_DIR_MODE });
            pending.push({ path: relative, identity: entry });
          } else if (entry.isSymbolicLink()) {
            spend(budget, relative);
            const link = readlinkSync(name);
            const resolved = normalize(join(path, link));
            if (
              isAbsolute(link) ||
              resolved === ".." ||
              resolved.startsWith(".." + sep)
            )
              refuse(relative, "a link that leaves the checkout");
            symlinkSync(link, destination);
          } else if (entry.isFile())
            copyFile(name, relative, entry, destination, budget);
          else refuse(relative, "a device, socket or pipe");
        }
      } finally {
        directory.closeSync();
      }
    }
  } finally {
    process.chdir(original);
  }
};
