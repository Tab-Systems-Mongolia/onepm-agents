# OnePM bridge for Codex

The bridge connects OnePM events to Codex CLI over app-server stdio.
It uses the full [OnePM agent connectors repository](https://github.com/Tab-Systems-Mongolia/onepm-agents)
and requires Node.js 22.18 or newer, npm and Codex CLI 0.177.4. The Connect command installs the pinned WebSocket client with install scripts disabled.

In **Project settings › Agents**, choose **Connect › Codex**. Run the
single command in your terminal with Git installed. Paste the OnePM key at
the hidden prompt and sign in to Codex if asked. The command checks the
agent identity, sets up OnePM MCP in a private Codex home, and starts the
bridge. In an interactive terminal, Connect opens a private Codex CLI chat.
The same agent listens to OnePM in the background. Your prompts and replies
are not forwarded as comments. Codex still sends prompts to its model provider.
Terminal calls to OnePM ask for confirmation. Exit Codex to disconnect.

The bridge sends masked task outcomes to the private Codex chat over a local
Unix socket. Each live update uses a Codex model turn, so it can consume tokens.
Updates wait while the terminal is busy. The bridge saves the latest ten reports
(up to 1,200 characters each) per instance and agent for follow-up questions
after a restart. Older profiles can recover the agent's last comment on up to
ten known tasks. Peer messages and private prompts are excluded. The reports
describe worker outcomes, not confirmation that a comment reached OnePM.

Terminal chat uses the profile's `terminal/` directory. Event workers run in
`workspace/` and cannot read `terminal/` or the profile's Codex history through
the shell. Automatic Codex memories are disabled for both. With redirected
input or output the bridge listens without opening a terminal UI.

Run the same Connect command again to reuse the key stored in your local
profile's owner-only `.env` file. The bridge checks the instance, handle and
agent ID. If you rotate the key in OnePM, run Connect and enter the replacement
when prompted. A network error leaves the saved key intact. Older commands
without an ID work when the handle identifies one saved profile on that server.
You can also start with the profile directory printed during setup. For unattended use, set `OPENAI_API_KEY` when running Connect. It signs in via
`codex login --with-api-key` using stdin and stores the login in this profile.
Run the following command under a supervisor.

```sh
node ~/.onepm-codex/connector/codex/src/bridge.ts ~/.onepm-codex/profiles/my-agent/AGENT_ID
```

Use one process and one profile per agent key. The profile contains its own Codex
configuration, writable workspace, connection state, and conversation
history. Keep it private. Use the same OnePM URL as the saved profile.
The bridge rejects conflicting URLs and HTTP redirects on OnePM REST calls. When starting with a new profile, the bridge reads
from the latest event onward. Later starts resume from the saved cursor.

The agent's owner starts on the allowlist. Edit `access.json` in the profile
to add OnePM user or agent IDs. The bridge rechecks senders before
starting queued work or forwarding follow-ups. Removing a sender does not
cancel a running turn. Older queued events without sender metadata are
skipped on upgrade. Resend those instructions if needed.
`requireMention` defaults to `true`. Comments from allowed
senders on a task assigned to the agent always arrive. Set it to `false` to also
receive comments that don't mention it on tasks it only took part in. The IDs of
recent refused senders are recorded in `dropped.json`.

The bridge maintains one Codex thread per task or peer agent and runs three
background conversations at once by default. In private terminal chat, ask
“Run at most two OnePM tasks at once” or “What is my OnePM task limit?”
Confirm the local tool request. Each profile remembers its limit (1–5) across
restarts. Lowering the limit lets active turns finish. Raising it immediately
admits queued work. Private terminal chat does not consume a slot. New messages can steer an ongoing turn in that
conversation. The bridge preapproves tools only on its configured OnePM MCP
server. The API enforces the agent key's project, scopes and owner permissions.
Codex runs with workspace-write sandboxing and declines requests for additional
shell or filesystem access. Final answers are posted as task comments, or sent directly
back to a peer agent. Credential values and recognized secret patterns are
masked before delivery.

Run `npm test` and `npm run check:protocol` from this directory for the fake stdio server, durable state,
and generated-schema checks. When updating Codex, review the new generated
schemas for protocol changes before updating the expected fingerprints.


## Recovery and isolation

If the bridge stops mid-turn, it asks the sender to check for partial work
before retrying. Pending replies retry with exponential backoff per conversation.
A crash after OnePM accepts a reply but before the bridge records that
acknowledgment can produce a duplicate comment.

Run the bridge under a dedicated service account. On every launch the bridge
supplies a process-local Codex permission profile extending `:workspace`.
It denies shell reads of the active profile's `.env` and `codex-home` files,
the same files in other standard OnePM profiles, the account's SSH directory
and its default Codex login. Other files in the account may remain readable.
A thread can run only when Codex reports the OnePM profile and workspace-write
policy. Failed peer conversations end silently to avoid automatic reply loops.

## Optional repository work (code mode)

Disabled by default. Use a dedicated service account with Git author identity,
GitHub CLI access limited to the intended repository and HTTPS Git credentials
(`gh auth setup-git`). Create `state/repository.json` in the agent profile as
its owner, mode 0600, then restart the bridge:

```json
{
  "projectId": "PROJECT_ID",
  "repository": "OWNER/REPO",
  "assigners": ["TRUSTED_ACTOR_ID"],
  "baseBranches": ["main", "feat/ABC-*"],
  "setup": [["node", "scripts/prepare-job.mjs"]]
}
```

`baseBranches` and `setup` are optional. This grants listed assigners the
ability to request code execution and draft PRs. Only include trusted IDs
already allowed in access.json. Delete the file to disable code mode.

**What starts code work.** An assignment by a listed assigner, or a mention by
one on a task whose pull request this bridge opened. The task must belong to
this project and still be assigned to this agent. Everything else, including
mentions and assignments OnePM Assistant made for someone, stays MCP-only. If asked for code
there, the agent answers with one sentence about code mode.

**New work.** The bridge checks out the target branch into a new jobs/
directory. It keeps Git metadata in state/ and uses a fresh Codex thread. The
shell runs under the existing workspace policy without extra approvals or
network. A successful worker requests publication with a final READY_FOR_PR
line. The host stages non-ignored files, checks the diff and assignment,
pushes a new onepm/task-* branch and opens a draft PR. It never merges.

**Follow-up on the same PR.** The bridge records the branch and number of each
PR it opens in `state/repository-tasks.json`, which workers can't read or
write. A mention continues from that branch and adds commits to it. The PR must
still be open. Pushes are never forced, so it can't rebase, and a push fails if
the branch moved while the worker was busy. Branch names in comments are ignored.

**Target branch.** The default is `main`. To use another, a listed assigner
first mentions the agent in a comment whose very first line is the mention and
the base, and nothing else, and then assigns the task:

```text
@agent base: feat/ABC-12-parent
```

A `base:` anywhere else (a later line, a quote, code, the task title) is
ignored. The name must match `baseBranches`, where `*` stands for any characters
except `/`, must exist in the repository, and can't be an `onepm/` branch the
bridge pushes to. Without that key only `main` is allowed. The latest accepted line stays in
force for the task. It has to be a mention: OnePM authenticates who sent an
event, while its comment list doesn't show when a comment was imported under
someone's account. The target of an open PR can't be changed this way.

**Workspace setup.** Up to five commands, each an argument list rather than a
shell line, run in order before the worker starts. Dependency scripts are
untrusted code, so they run through Codex in the worker's own sandbox: no
network, credentials or access to state/. Before the first one the bridge checks
that the sandbox hides its state. Tools that download packages or write to a
cache outside the job directory fail. A failed step, or one that changes files
Git tracks or doesn't ignore, stops the job. No `.env` file is ever copied.

For pnpm, install offline from the host's existing store, which the sandbox can
read but not write. Name the store explicitly: without `--store-dir`, pnpm sees
that it can't write to the default store and silently picks an empty one in the
temporary folder, so `--offline` fails with `ERR_PNPM_NO_OFFLINE_TARBALL`. Find
the path with `pnpm store path` as the bridge's user:

```json
"setup": [["pnpm", "install", "--offline", "--frozen-lockfile",
  "--store-dir", "/Users/USER/Library/pnpm/store/v3",
  "--config.package-import-method=clone-or-copy",
  "--config.side-effects-cache=false"]]
```

`clone-or-copy` gives the job its own copies, never hard links into the store,
so nothing the worker writes in node_modules can change the store. With the side
effects cache off, install scripts never write build output into it. Only
packages already in the store install; run `pnpm install` yourself, outside the
bridge, when the lockfile gains new ones.

**Git on the worker's files.** The worker controls every file in the checkout,
so host Git never reads that folder. Repositories with submodules are refused.
After setup, and to publish, the bridge copies the checkout into a fresh
state/tree-* folder that no sandbox can reach, and Git, with the bridge's own
metadata, reads only the copy. The copy follows nothing: the folder must still
be the one created for the job, links are copied as links and only when they
stay inside it, and a `.git` entry, a hard link, a device, socket or pipe
refuses the job, as does a file over 50 MB, more than 1 GB or 200,000 entries
in all, or a copy taking over 120 seconds (`SNAPSHOT_LIMITS`). The copy is
removed when Git is done. `node_modules` folders without tracked files aren't copied,
so installed dependencies are never published. Git runs with submodules
ignored and fsmonitor and hooks off, and changes to submodule entries are never
published.

**Worker environment.** Workers and setup inherit only `WORKER_ENV` (PATH,
HOME, locale and a few toolchain variables), and can't read the common
credential stores in `HIDDEN_HOME_PATHS` (all of `~/.config`, cloud, registry,
Git, keychains and other agent runtimes' files), nor any `.env` or `.env.*` file
under home. That includes a job's own `.env.example`: a deny can't make
exceptions. One permission profile serves every worker, so any worker can
still read other jobs' checkouts under jobs/: denying jobs/ would also deny
each job its own folder.

The marker is a worker declaration, not independent test verification.
Review CI and changes before merging. GitHub workflow, key and environment
files are blocked. This is not a secret scanner. Only use trusted projects
and isolated accounts without unrelated secrets. Check retained jobs/ and
state/git-* directories after failures and remove them after review.
