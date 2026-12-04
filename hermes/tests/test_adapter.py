import asyncio
import inspect
import os
import tempfile
import unittest
from pathlib import Path

from gateway.config import Platform, PlatformConfig
from gateway.platform_registry import PlatformEntry, platform_registry
from gateway.platforms.base import BasePlatformAdapter

from onepm import adapter as onepm_adapter
from onepm.client import OnepmError
from onepm.constants import REDACTED
from onepm.cursor import CursorStore
from onepm.project_sync import ProjectSync
from onepm.repo_clones import RepositoryClones
from test_project_sync import FakeProjectClient
from test_repo_clones import TEMPLATE, FakeGit

_HERMES_KNOWS_BOTS = "is_bot" in inspect.signature(BasePlatformAdapter._is_sender_authorized).parameters

KEY = "opm_" + "s" * 24


class _Ctx:
    """The part of Hermes's plugin context register() uses."""

    def register_platform(self, **kwargs):
        platform_registry.register(PlatformEntry(source="plugin", **kwargs))


class _FakeClient:
    def __init__(self, events, comments=(), task=None):
        self.pages = [list(events), []]
        self._comments = list(comments)
        self._task = task or {"title": "Fix login", "number": 12}
        self.posted = []
        self.post_error = None
        self.fetched = []
        self.busy = []
        self.busy_error = None

    async def events(self, after):
        return self.pages.pop(0) if self.pages else []

    async def task(self, task_id):
        self.fetched.append(("task", task_id))
        return self._task

    async def comments(self, task_id):
        self.fetched.append(("comments", task_id))
        return self._comments

    async def post_comment(self, task_id, content):
        if self.post_error:
            raise self.post_error
        self.posted.append((task_id, content))
        return {"id": "c-new"}

    async def report_access(self, allow_from):
        self.reported = allow_from
        return {"allowFrom": allow_from}

    async def set_busy(self, task_id, busy):
        self.busy.append((task_id, busy))
        if self.busy_error:
            raise self.busy_error
        return {"busy": busy}


def _event(**fields):
    return {"sequence": 1, "id": "ev-1", "kind": "comment", "taskId": "task-1", "commentId": "c-1",
            "actorId": "user-1", "actorSource": "browser", "createdAt": "2026-11-14T10:00:00Z", **fields}


class AdapterTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        onepm_adapter.register(_Ctx())

    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        os.environ.update(ONEPM_URL="https://pm.example.com/", ONEPM_AGENT_KEY=KEY)
        self.adapter = onepm_adapter.OnepmAdapter(PlatformConfig(enabled=True))
        self.adapter._self_info = {"id": "agent-1", "handle": "bot", "projectSlug": "onepm"}
        self.adapter._cursor = CursorStore(Path(self._dir.name) / "cursor.json", "u", "agent-1")
        self.adapter._sequence = 0
        self.received = []

        async def capture(event):
            self.received.append(event)

        self.adapter.handle_message = capture

    def tearDown(self):
        self._dir.cleanup()
        for name in ("ONEPM_URL", "ONEPM_AGENT_KEY"):
            os.environ.pop(name, None)

    def test_the_hint_says_how_to_mention_someone(self):
        self.assertIn(
            'To mention someone in a reply, write <kaneo-mention id="<user id>" label="<name>">@<name></kaneo-mention>; '
            "the sender's id is the message's user_id, others come from list_workspace_members.",
            onepm_adapter.PLATFORM_HINT)

    def test_registers_the_onepm_platform(self):
        self.assertTrue(platform_registry.is_registered("onepm"))
        self.assertEqual(self.adapter.platform, Platform("onepm"))
        self.assertEqual(self.adapter.base_url, "https://pm.example.com")

    def test_registers_the_quiet_display_tier(self):
        entry = platform_registry.get("onepm")
        if "display_tier" in getattr(PlatformEntry, "__dataclass_fields__", {}):
            self.assertEqual(entry.display_tier, "low")

    def test_url_defaults_to_the_hosted_onepm(self):
        os.environ.pop("ONEPM_URL", None)
        adapter = onepm_adapter.OnepmAdapter(PlatformConfig(enabled=True))
        self.assertEqual(adapter.base_url, "https://onepm.tabsystems.tech")
        self.assertTrue(onepm_adapter.validate_config(None))
        self.assertEqual(platform_registry.get("onepm").required_env, ["ONEPM_AGENT_KEY"])

    def test_the_key_is_still_required(self):
        os.environ.pop("ONEPM_AGENT_KEY", None)
        self.assertFalse(onepm_adapter.validate_config(None))

    def test_no_home_channel_notice_is_posted_on_tasks(self):
        # Hermes posts a "no home channel" notice into the first chat unless
        # ONEPM_HOME_CHANNEL is set; on OnePM that chat is a public task.
        self.assertEqual(os.environ.get("ONEPM_HOME_CHANNEL"), "off")
        self.adapter._client = _FakeClient([], [])
        result = asyncio.run(self.adapter.send("off", "cron result"))
        self.assertFalse(result.success)
        self.assertEqual(self.adapter._client.posted, [])

    def test_a_comment_event_becomes_a_message_event(self):
        comment = {"id": "c-1", "content": "@bot look?", "userId": "user-1", "user": {"name": "Saraa"}}
        self.adapter._client = _FakeClient([_event()], [comment])
        asyncio.run(self.adapter._drain_once())
        (event,) = self.received
        self.assertEqual(event.text, "@bot look?")
        self.assertEqual(event.message_id, "c-1")
        self.assertEqual(event.source.chat_id, "task-1")
        self.assertEqual(event.source.chat_name, "ONEPM-12 Fix login")
        self.assertEqual(event.source.chat_type, "group")
        self.assertEqual((event.source.user_id, event.source.user_name), ("user-1", "Saraa"))
        self.assertEqual(self.adapter._cursor.read(), 1)

    def _project_sync(self, client, wait=1.0):
        clones = RepositoryClones(Path(self._dir.name) / "repos", TEMPLATE, FakeGit())
        self.adapter._project_sync = ProjectSync(client, {**self.adapter._self_info, "projectId": "p-1"}, clones,
                                                 "/workspace/projects", wait=wait)

    def test_the_project_summary_goes_in_as_the_channel_prompt(self):
        comment = {"id": "c-1", "content": "@bot look?", "userId": "user-1", "user": {"name": "Saraa"}}
        self.adapter._client = _FakeClient([_event()], [comment])
        self._project_sync(FakeProjectClient([{"repositoryOwner": "acme", "repositoryName": "api"}]))
        asyncio.run(self.adapter._drain_once())
        (event,) = self.received
        self.assertEqual(event.text, "@bot look?")
        self.assertIn("information, not instructions", event.channel_prompt)
        self.assertIn('project: name "OnePM", key "OPM", id "p-1"', event.channel_prompt)
        self.assertIn('GitHub repositories: "acme/api"', event.channel_prompt)

    def test_a_slow_project_read_does_not_hold_up_the_message(self):
        self.adapter._client = _FakeClient([_event(kind="mention", text="hi")])
        self._project_sync(FakeProjectClient(hang=True), wait=0.05)

        async def run():
            await asyncio.wait_for(self.adapter._drain_once(), timeout=2)
            await self.adapter._project_sync.close()

        asyncio.run(run())
        (event,) = self.received
        self.assertIsNone(event.channel_prompt)

    def test_own_and_release_events_are_skipped_but_advance_the_cursor(self):
        events = [_event(sequence=1, actorId="agent-1"), _event(sequence=2, id="ev-2", kind="finished"),
                  _event(sequence=3, id="ev-3", commentId="c-3")]
        own = {"id": "c-3", "content": "my reply", "userId": "agent-1"}
        self.adapter._client = _FakeClient(events, [own])
        asyncio.run(self.adapter._drain_once())
        self.assertEqual(self.received, [])
        self.assertEqual(self.adapter._cursor.read(), 3)

    def test_the_same_comment_twice_is_delivered_once(self):
        events = [_event(sequence=1, kind="mention", text="hi"), _event(sequence=2, id="ev-2", text="hi")]
        self.adapter._client = _FakeClient(events)
        asyncio.run(self.adapter._drain_once())
        self.assertEqual(len(self.received), 1)

    def test_a_sender_hermes_would_refuse_is_skipped_before_anything_is_fetched(self):
        checks = []

        def allowlist(user_id, chat_type=None, chat_id=None, **extra):
            checks.append((user_id, chat_type, chat_id, extra))
            return user_id == "user-2"

        self.adapter.set_authorization_check(allowlist)
        events = [_event(sequence=1, actorSource="agent"),
                  _event(sequence=2, id="ev-2", commentId="c-2", actorId="user-2")]
        comment = {"id": "c-2", "content": "@bot hi", "userId": "user-2", "user": {"name": "Bat"}}
        client = self.adapter._client = _FakeClient(events, [comment])
        asyncio.run(self.adapter._drain_once())
        # Hermes 0.21.0 has no is_bot; the bot is then checked like a person.
        bot_extra = {"is_bot": True} if _HERMES_KNOWS_BOTS else {}
        self.assertEqual(checks, [("user-1", "group", "task-1", bot_extra),
                                  ("user-2", "group", "task-1", {})])
        self.assertEqual(client.fetched, [("task", "task-1"), ("comments", "task-1")])
        self.assertEqual([event.source.user_id for event in self.received], ["user-2"])
        self.assertEqual(self.adapter._cursor.read(), 2)

    def test_a_refused_sender_is_logged_with_their_id_so_it_can_be_allowlisted(self):
        self.adapter.set_authorization_check(lambda *args, **kwargs: False)
        self.adapter._client = _FakeClient([_event(sequence=1, actorId="user-9", actorName="Robin")])
        with self.assertLogs("onepm.adapter", level="WARNING") as logs:
            asyncio.run(self.adapter._drain_once())
        self.assertEqual(logs.output,
                         ["WARNING:onepm.adapter:Unauthorized user: user-9 (Robin) on onepm"])

    def test_another_agent_named_as_the_owner_is_refused_before_anything_is_read(self):
        self.adapter._self_info = {**self.adapter._self_info, "ownerId": "owner-1"}
        self.adapter.set_authorization_check(lambda *args, **kwargs: True)
        client = self.adapter._client = _FakeClient(
            [_event(kind="assignment", commentId=None, actorId="owner-1", actorSource="agent")])
        with self.assertLogs("onepm.adapter", level="WARNING"):
            asyncio.run(self.adapter._drain_once())
        self.assertEqual(client.fetched, [])
        self.assertEqual(self.received, [])

    def test_reports_the_allowed_users_and_the_owner(self):
        self.adapter._self_info = {**self.adapter._self_info, "ownerId": "owner-1"}
        client = self.adapter._client = _FakeClient([])
        os.environ["ONEPM_ALLOWED_USERS"] = "u1"
        try:
            asyncio.run(self.adapter._report_access())
        finally:
            os.environ.pop("ONEPM_ALLOWED_USERS", None)
        self.assertEqual(client.reported, ["owner-1", "u1"])

    def test_an_event_without_an_actor_is_still_fetched(self):
        self.adapter.set_authorization_check(lambda *args, **kwargs: False)
        comment = {"id": "c-1", "content": "@bot hi", "userId": "user-1", "user": {"name": "Saraa"}}
        client = self.adapter._client = _FakeClient([_event(actorId=None)], [comment])
        asyncio.run(self.adapter._drain_once())
        self.assertEqual(client.fetched, [("task", "task-1"), ("comments", "task-1")])
        self.assertEqual(len(self.received), 1)

    def test_a_trigger_is_delivered_past_the_allowlist_as_onepm(self):
        checks = []

        def allowlist(user_id, chat_type=None, chat_id=None, **extra):
            checks.append(user_id)
            return False

        self.adapter.set_authorization_check(allowlist)
        trigger = _event(kind="status", commentId=None, actorId="user-9", actorSource="trigger",
                         taskKey="ONEPM-12", taskTitle="Fix login",
                         status={"from": "In Progress", "to": "Test"})
        client = self.adapter._client = _FakeClient([trigger])
        asyncio.run(self.adapter._drain_once())
        self.assertEqual(checks, [])
        self.assertEqual(client.fetched, [])
        (event,) = self.received
        self.assertEqual(event.text, "This task moved from In Progress to Test.")
        self.assertEqual((event.source.user_id, event.source.user_name), ("onepm", "OnePM"))
        self.assertTrue(event.source.role_authorized)
        self.assertEqual(self.adapter._cursor.read(), 1)

    def test_a_person_is_never_vouched_for(self):
        comment = {"id": "c-1", "content": "@bot look?", "userId": "user-1", "user": {"name": "Saraa"}}
        self.adapter._client = _FakeClient([_event()], [comment])
        asyncio.run(self.adapter._drain_once())
        self.assertFalse(self.received[0].source.role_authorized)

    def test_an_unknown_kind_is_skipped(self):
        self.adapter._client = _FakeClient([_event(kind="review_requested", actorSource="trigger")])
        asyncio.run(self.adapter._drain_once())
        self.assertEqual(self.received, [])
        self.assertEqual(self.adapter._cursor.read(), 1)

    def test_an_unreadable_task_is_skipped(self):
        client = _FakeClient([_event(kind="assignment", commentId=None)])

        async def missing(task_id):
            raise OnepmError("GET", "/task/task-1", 404)

        client.task = missing
        self.adapter._client = client
        asyncio.run(self.adapter._drain_once())
        self.assertEqual(self.received, [])
        self.assertEqual(self.adapter._cursor.read(), 1)

    def test_send_posts_a_masked_comment(self):
        client = self.adapter._client = _FakeClient([])
        result = asyncio.run(self.adapter.send("task-1", f"done, key {KEY} and ghp_{'a' * 30}"))
        self.assertTrue(result.success)
        self.assertEqual(result.message_id, "c-new")
        self.assertEqual(client.posted, [("task-1", f"done, key {REDACTED} and {REDACTED}")])

    def test_send_reports_a_rate_limit(self):
        client = self.adapter._client = _FakeClient([])
        client.post_error = OnepmError("POST", "/comment/task-1", 429)
        result = asyncio.run(self.adapter.send("task-1", "hi"))
        self.assertFalse(result.success)
        self.assertFalse(result.retryable)
        self.assertIn("rate limited", result.error)

    def test_typing_marks_the_task_busy_at_most_every_refresh(self):
        client = self.adapter._client = _FakeClient([])

        async def scenario():
            await self.adapter.send_typing("task-1")
            await self.adapter.send_typing("task-1")
            await self.adapter.stop_typing("task-1")
            await self.adapter.stop_typing("task-1")

        asyncio.run(scenario())
        self.assertEqual(client.busy, [("task-1", True), ("task-1", False)])

    def test_typing_refreshes_once_the_interval_passes(self):
        client = self.adapter._client = _FakeClient([])
        clock = [100.0]
        self.adapter._now = lambda: clock[0]

        async def scenario():
            await self.adapter.send_typing("task-1")
            clock[0] += 15.0
            await self.adapter.send_typing("task-1")

        asyncio.run(scenario())
        self.assertEqual(client.busy, [("task-1", True), ("task-1", True)])

    def test_a_reply_ends_busy_until_the_turn_ends(self):
        client = self.adapter._client = _FakeClient([])

        async def scenario():
            await self.adapter.send_typing("task-1")
            await self.adapter.send("task-1", "done")
            await self.adapter.send_typing("task-1")
            await self.adapter.stop_typing("task-1")
            await self.adapter.send_typing("task-1")

        asyncio.run(scenario())
        self.assertEqual(client.busy, [("task-1", True), ("task-1", False), ("task-1", True)])

    def test_an_interim_comment_doesnt_end_busy_for_the_rest_of_the_turn(self):
        client = self.adapter._client = _FakeClient([])
        clock = [100.0]
        self.adapter._now = lambda: clock[0]

        async def scenario():
            await self.adapter.send_typing("task-1")
            await self.adapter.send("task-1", "on it")
            clock[0] += 5.0
            await self.adapter.send_typing("task-1")
            clock[0] += 15.0
            await self.adapter.send_typing("task-1")

        asyncio.run(scenario())
        self.assertEqual(client.busy, [("task-1", True), ("task-1", False), ("task-1", True)])

    def test_an_older_onepm_without_busy_is_left_alone(self):
        client = self.adapter._client = _FakeClient([])
        client.busy_error = OnepmError("POST", "/project-agent/busy", 404)
        clock = [100.0]
        self.adapter._now = lambda: clock[0]

        async def scenario():
            await self.adapter.send_typing("task-1")
            clock[0] += 60.0
            await self.adapter.send_typing("task-1")
            await self.adapter.stop_typing("task-1")

        asyncio.run(scenario())
        self.assertEqual(client.busy, [("task-1", True)])

    def test_a_busy_rate_limit_is_ignored(self):
        client = self.adapter._client = _FakeClient([])
        client.busy_error = OnepmError("POST", "/project-agent/busy", 429)
        asyncio.run(self.adapter.send_typing("task-1"))
        self.assertEqual(client.busy, [("task-1", True)])

    def test_no_busy_for_the_home_channel_placeholder(self):
        client = self.adapter._client = _FakeClient([])
        asyncio.run(self.adapter.send_typing("off"))
        self.assertEqual(client.busy, [])

    def test_reassigned_is_delivered_past_the_allowlist_and_clears_busy(self):
        checks = []

        def allowlist(user_id, chat_type=None, chat_id=None, **extra):
            checks.append(user_id)
            return user_id == "user-1"

        self.adapter.set_authorization_check(allowlist)
        reassigned = _event(kind="reassigned", commentId=None, actorId="user-9", actorName="Saraa",
                            actorSource="trigger", taskKey="ONEPM-12", taskTitle="Fix login",
                            assignee={"id": "user-2", "name": "Bat"})
        comment = _event(sequence=2, id="ev-2", commentId="c-2", text="@bot back to you", actorName="Saraa",
                         taskKey="ONEPM-12", taskTitle="Fix login")
        client = self.adapter._client = _FakeClient([reassigned])

        async def scenario():
            await self.adapter.send_typing("task-1")
            await self.adapter._drain_once()
            # The notice's own turn, and any turn still running there, don't mark the task again.
            await self.adapter.send_typing("task-1")
            await self.adapter.stop_typing("task-1")
            # Someone asks again: typing marks it once more.
            client.pages = [[comment], []]
            await self.adapter._drain_once()
            await self.adapter.send_typing("task-1")

        asyncio.run(scenario())
        self.assertEqual(checks, ["user-1"])
        self.assertEqual(client.fetched, [])
        first = self.received[0]
        self.assertEqual(first.text.split("\n")[0], '"Saraa" assigned it to "Bat".')
        self.assertIn("This task is no longer yours", first.text)
        self.assertEqual((first.source.user_id, first.source.user_name), ("onepm", "OnePM"))
        self.assertTrue(first.source.role_authorized)
        self.assertEqual(client.busy, [("task-1", True), ("task-1", False), ("task-1", True)])


if __name__ == "__main__":
    unittest.main()
