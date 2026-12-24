import {
  API_KEY_HEADER,
  NOT_FOUND_STATUS,
  RATE_LIMITED_STATUS,
} from "../constants/onepm.mjs";

export class OnepmHttpError extends Error {
  constructor(method, path, status) {
    super(`${method} ${path}: HTTP ${status}`);
    this.status = status;
  }
}

export const createOnepmClient = (baseUrl, apiKey, fetchImpl = fetch) => {
  const request = async (path, init = {}) => {
    const method = init.method ?? "GET";
    const response = await fetchImpl(`${baseUrl}/api${path}`, {
      ...init,
      method,
      headers: { "content-type": "application/json", [API_KEY_HEADER]: apiKey },
    });
    if (!response.ok) throw new OnepmHttpError(method, path, response.status);
    return response.json();
  };
  const id = (value) => encodeURIComponent(value);

  return {
    // init carries an optional abort signal.
    self: (init) => request("/project-agent/self", init),
    project: (projectId, init) => request(`/project/${id(projectId)}`, init),
    columns: (projectId, init) => request(`/column/${id(projectId)}`, init),
    repositories: (projectId, init) =>
      request(`/github-repository/project/${id(projectId)}`, init),
    pages: (projectId, init) =>
      request(`/project-page/project/${id(projectId)}`, init),
    // Where git events (a push, a merged pull request) move its tasks.
    automations: (init) => request("/project-agent/automations", init),
    events: (after) =>
      request(
        `/project-agent/events${after === null ? "" : `?after=${after}`}`,
      ),
    task: (taskId) => request(`/task/${id(taskId)}`),
    comments: (taskId) => request(`/comment/${id(taskId)}`),
    postComment: (taskId, content) =>
      request(`/comment/${id(taskId)}`, {
        method: "POST",
        body: JSON.stringify({ content }),
      }),
    // Who may assign or mention the agent, from access.json.
    reportAccess: (allowFrom) =>
      request("/project-agent/access", {
        method: "PUT",
        body: JSON.stringify({ allowFrom }),
      }),
    // Makes the agent the assignee of a task nobody has.
    claim: (taskId) =>
      request("/project-agent/claim", {
        method: "POST",
        body: JSON.stringify({ taskId }),
      }),
    // Writes to another agent of the same owner (ONEPM-293).
    messageAgent: (to, text) =>
      request("/project-agent/messages", {
        method: "POST",
        body: JSON.stringify({ to, text }),
      }),
    // Adds the agent's own emoji reaction to a comment (ONEPM-318).
    react: (commentId, emoji) =>
      request(`/comment-reaction/${id(commentId)}`, {
        method: "PUT",
        body: JSON.stringify({ emoji, reacted: true }),
      }),
    // Shows people the agent is writing a reply on the task.
    setBusy: (taskId, busy) =>
      request("/project-agent/busy", {
        method: "POST",
        body: JSON.stringify({ taskId, busy }),
      }),
  };
};

export const isRateLimited = (error) =>
  error instanceof OnepmHttpError && error.status === RATE_LIMITED_STATUS;

export const isNotFound = (error) =>
  error instanceof OnepmHttpError && error.status === NOT_FOUND_STATUS;
