import { peerOfChat } from "../../../claude-code/src/lib/agentChat.mjs";
import { taskKeyOf } from "../../../claude-code/src/lib/eventMessage.mjs";
import { maskSecrets } from "../../../claude-code/src/lib/maskSecrets.mjs";
import { REPORT_HISTORY_LIMIT, REPORT_LENGTH } from "../constants/index.ts";
import type { ReportClient, TaskReport } from "../types/index.ts";

// Older inboxes kept worker thread IDs but discarded successfully posted replies.
export const recoverTaskReports = async (
  ids: string[],
  client: ReportClient,
  self: { id: string; projectSlug: string },
  secrets: (string | undefined)[],
) => {
  const tasks = ids
    .filter((id) => !peerOfChat(id))
    .slice(-REPORT_HISTORY_LIMIT);
  const recovered = await Promise.all(
    tasks.map(async (id): Promise<TaskReport | undefined> => {
      try {
        const comments = await client.comments(id);
        const own = comments.findLast(
          (comment) =>
            comment.userId === self.id &&
            comment.taskId === id &&
            !comment.onBehalfOfId,
        );
        if (!own) return;
        const task = await client.task(id);
        return {
          ticket: taskKeyOf(self.projectSlug, task.number) ?? id,
          finishedAt: new Date(own.createdAt).toISOString(),
          outcome: maskSecrets(own.content, secrets).slice(0, REPORT_LENGTH),
        };
      } catch {
        // Deleted or inaccessible tasks must not block terminal startup.
        return;
      }
    }),
  );
  return recovered
    .filter((report) => report !== undefined)
    .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
};
