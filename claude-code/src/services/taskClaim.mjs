import {
  CLAIM_OTHER_ASSIGNEE_TEXT,
  CLAIM_TAKEN_TEXT,
} from "../constants/channel.mjs";
import { errorMessage } from "../lib/errorMessage.mjs";
import { isRateLimited } from "./onepmClient.mjs";

// The agent takes a task nobody has when it starts work there (a working
// reply or set_working), so it needn't remember to assign
// itself (ONEPM-274). OnePM never takes a task from someone who has it; then
// the agent hears whose it is. Each task is asked about once per session,
// and an older OnePM without the route only costs one log line per task.
export const createTaskClaim = ({ client, getSelfId, log }) => {
  const asked = new Set();

  return async (taskId) => {
    if (asked.has(taskId)) return null;
    asked.add(taskId);
    try {
      const { assigned, assigneeId } = await client.claim(taskId);
      if (assigned) return CLAIM_TAKEN_TEXT;
      if (assigneeId && assigneeId !== getSelfId())
        return `${CLAIM_OTHER_ASSIGNEE_TEXT} ${assigneeId}`;
      return null;
    } catch (error) {
      if (isRateLimited(error)) asked.delete(taskId);
      log(`couldn't take task ${taskId}: ${errorMessage(error)}`);
      return null;
    }
  };
};
