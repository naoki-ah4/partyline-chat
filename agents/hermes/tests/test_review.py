"""Review items 1, 3, 4, 5, 6, 7 and 9 for the Partyline gateway adapter."""
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_adapter
from gateway.platforms.base import SendResult
from hermes_partyline.adapter import CursorStore, PartylineAdapter, register

ROOMS = {
    'room': {'kind': 'room', 'name': 'general'},
    'dm1': {'kind': 'dm', 'peerId': 'human-id'},
}


def make_adapter(path, rooms=None):
    a = test_adapter.AdapterTests().make_adapter(path)
    a.rooms = ROOMS if rooms is None else rooms
    # Labels are pre-populated, so no HTTP lookup runs in these tests.
    a.rooms_enabled = False
    return a


def message(mid, room, body, who='human-id', handle='human'):
    return {'id': mid, 'roomId': room, 'author': {'id': who, 'handle': handle}, 'body': body}


class RegistrationTests(unittest.TestCase):
    def test_display_tier_is_low_and_message_editing_is_unsupported(self):
        class Ctx:
            def register_platform(self, **kwargs):
                self.kwargs = kwargs
        ctx = Ctx()
        register(ctx)
        self.assertEqual(ctx.kwargs['display_tier'], 'low')
        self.assertIs(PartylineAdapter.SUPPORTS_MESSAGE_EDITING, False)
        # Peers need an explicit @name, and that rule is in the platform hint too.
        self.assertIn('@name', ctx.kwargs['platform_hint'])
        self.assertIn('peers', ctx.kwargs['platform_hint'])


class PromptAndRoomTests(unittest.IsolatedAsyncioTestCase):
    async def test_room_name_and_direct_message_are_reflected_in_source_and_prompt(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            await a._receive(message('001', 'room', 'hello'))
            event = a.handle_message.await_args.args[0]
            self.assertEqual((event.source.chat_id, event.source.chat_type, event.source.chat_name),
                             ('room', 'group', 'general'))
            self.assertIn("'general'", event.channel_prompt)
            self.assertIn('@bot', event.channel_prompt)
            self.assertIn('@name', event.channel_prompt)
            self.assertIn('peers', event.channel_prompt)

            await a._receive(message('002', 'dm1', 'hi'))
            event = a.handle_message.await_args.args[0]
            self.assertEqual((event.source.chat_id, event.source.chat_type, event.source.chat_name),
                             ('dm1', 'dm', 'human'))
            self.assertIn('direct-message', event.channel_prompt)

    async def test_unknown_room_falls_back_to_its_id(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            await a._receive(message('001', 'elsewhere', 'hello'))
            event = a.handle_message.await_args.args[0]
            self.assertEqual((event.source.chat_type, event.source.chat_name), ('group', 'elsewhere'))

    async def test_source_key_matches_between_scheduling_and_dispatch(self):
        from gateway.session import build_session_key
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a._source_session_key = lambda s: build_session_key(s)
            keys = []
            a._has_clarification = lambda key: keys.append(key) or False
            task = a._schedule_message(message('001', 'room', 'hello'))
            await asyncio.wait_for(task, 1)
            event = a.handle_message.await_args.args[0]
            self.assertEqual(keys, [a._source_session_key(event.source)])


class RetractionNoticeTests(unittest.IsolatedAsyncioTestCase):
    async def test_processed_retraction_is_described_once_without_its_body(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            await a._receive(message('001', 'room', 'SENSITIVE original request'))
            self.assertEqual(a.store.retract('001', 'room'), 'accepted')

            await a._receive(message('002', 'room', 'next'))
            prompt = a.handle_message.await_args.args[0].channel_prompt
            self.assertIn('retracted', prompt)
            self.assertNotIn('SENSITIVE', prompt)

            await a._receive(message('003', 'room', 'again'))
            self.assertNotIn('retracted', a.handle_message.await_args.args[0].channel_prompt)

    async def test_pending_retraction_leaves_no_notice_and_no_payload(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a.store.ingest(message('001', 'room', 'SENSITIVE never dispatched'))
            self.assertEqual(a.store.retract('001', 'room'), 'pending')
            await a._receive(message('002', 'room', 'next'))
            self.assertNotIn('retracted', a.handle_message.await_args.args[0].channel_prompt)
            with a.store._db() as db:
                self.assertEqual(db.execute("SELECT payload FROM inbox WHERE id='001'").fetchone()[0], '{}')


class ApprovalPromptTests(unittest.IsolatedAsyncioTestCase):
    async def test_room_approval_prompt_names_the_mention_but_direct_message_does_not(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a.send = AsyncMock(return_value=SendResult(success=True))
            await a.send_exec_approval(chat_id='room', command='rm -rf /tmp/x', session_key='s',
                                       description='dangerous', request_id='r1')
            text = a.send.await_args.args[1]
            self.assertIn('@bot /approve', text)
            self.assertIn('@bot /deny', text)

            await a.send_exec_approval(chat_id='dm1', command='rm -rf /tmp/x', session_key='s',
                                       description='dangerous', request_id='r2')
            text = a.send.await_args.args[1]
            self.assertIn('`/approve`', text)
            self.assertNotIn('@bot /approve', text)


class CancelTests(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_drops_only_older_pending_work_in_its_own_room(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a.store.ingest(message('002', 'room', 'queued one'))
            a.store.ingest(message('003', 'room', 'queued two'))
            a.store.ingest(message('004', 'other', 'other room'))
            await a._receive(message('005', 'room', '@bot /cancel'))
            self.assertEqual(a.handle_message.await_args.args[0].text, '/stop')
            self.assertEqual(a.store.status('002'), 'ignored')
            self.assertEqual(a.store.status('003'), 'ignored')
            self.assertEqual(a.store.status('004'), 'pending')
            with a.store._db() as db:
                payloads = dict(db.execute('SELECT id, payload FROM inbox').fetchall())
            self.assertEqual(payloads['002'], '{}')
            self.assertIn('other room', payloads['004'])

            # A request posted after the cancel, and work in another room, still runs.
            await a._receive(message('006', 'room', 'successor'))
            await a._receive(message('007', 'other', 'unrelated'))
            self.assertEqual(a.handle_message.await_count, 3)

    async def test_cancel_does_not_touch_a_running_turn(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a._active_sessions['room'] = asyncio.Event()
            try:
                await a._receive(message('001', 'room', '@bot /cancel'))
                self.assertEqual(a.handle_message.await_args.args[0].text, '/stop')
                self.assertFalse(a.store.claim('001'))
            finally:
                a._active_sessions.pop('room', None)


class PeerTextTests(unittest.IsolatedAsyncioTestCase):
    async def test_agent_slash_text_is_delivered_as_plain_text_without_control(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a.allowed.add('agent-2')
            await a._receive(message('001', 'room', '/etc/hosts を見て', who='agent-2', handle='peer'))
            event = a.handle_message.await_args.args[0]
            self.assertEqual(event.text, '/etc/hosts を見て')
            self.assertIs(event.allow_gateway_control, False)
            self.assertIsNone(event.get_command())
            self.assertEqual(event.source.user_id, 'agent-2')

    async def test_agent_slash_text_scheduled_through_the_live_path_is_not_dropped(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a.allowed.add('agent-2')
            task = a._schedule_message(message('001', 'room', '/etc/hosts を見て', who='agent-2', handle='peer'))
            await asyncio.wait_for(task, 1)
            event = a.handle_message.await_args.args[0]
            self.assertEqual(event.text, '/etc/hosts を見て')
            self.assertIs(event.allow_gateway_control, False)


class PurgeTests(unittest.IsolatedAsyncioTestCase):
    async def test_acceptance_purges_the_body_but_keeps_the_restart_verdict(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            await a._receive(message('001', 'room', 'SECRET body'))
            with a.store._db() as db:
                status, payload = db.execute("SELECT status, payload FROM inbox WHERE id='001'").fetchone()
            self.assertEqual((status, payload), ('accepted', '{}'))
            self.assertEqual(CursorStore(a.store.path).pending(), [])
            # Durability: the accepted row and its work row still tell a restart not to replay it.
            self.assertEqual(a.store.interrupt_claims(), 1)


if __name__ == '__main__':
    unittest.main()
