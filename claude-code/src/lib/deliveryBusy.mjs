import {
  BUSY_DELIVERY_MAX_MS,
  BUSY_WORKING_MAX_MS,
  EVENT_KINDS,
  TRIGGER_KINDS,
} from "../constants/onepm.mjs";

// How long a delivered event keeps its task's busy mark, or null for none.
// An assignment or a mention asks the agent for work, so the mark stays
// until its final reply clears it, without the agent having to turn it on
// (ONEPM-274). A comment may need no answer and marks the task briefly; a
// trigger notice asks for nothing and shows no mark.
export const deliveryBusyMs = (kind) => {
  if (TRIGGER_KINDS.includes(kind)) return null;
  // A conversation with another agent has no task to mark (ONEPM-293).
  if (kind === EVENT_KINDS.agentMessage) return null;
  if (kind === EVENT_KINDS.assignment || kind === EVENT_KINDS.mention)
    return BUSY_WORKING_MAX_MS;
  return BUSY_DELIVERY_MAX_MS;
};
