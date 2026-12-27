"""Room labels, prompts, retraction notices, approvals, cancellation and ordering of peer requests."""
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

    async def test_prompt_lists_the_current_members_by_their_exact_names(self):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            a.rooms_enabled = True
            everyone = {'kind': 'room', 'name': 'general', 'members': ['agent-id', 'human-id', 'agent-2', 'disabled-id']}
            a._get_rooms = AsyncMock(return_value={'room': {**everyone, 'members': ['agent-id', 'human-id']}})
            await a._receive(message('001', 'room', 'hello'))
            self.assertNotIn('@peer', a.handle_message.await_args.args[0].channel_prompt)

            a._get_rooms.return_value = {'room': everyone}
            await a._receive(message('002', 'room', 'talk to the peer'))
            prompt = a.handle_message.await_args.args[0].channel_prompt
            self.assertIn('- @peer (peer, agent)', prompt)
            self.assertIn('- @human (human, human)', prompt)
            self.assertNotIn('- @bot', prompt)
            self.assertNotIn('@disabled', prompt)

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
            self.assertIs(a.handle_message.await_args.args[0].allow_gateway_control, True)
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

class PeerOrderTests(unittest.IsolatedAsyncioTestCase):
    async def run_in_order(self, bodies, kinds_known=True):
        with tempfile.TemporaryDirectory() as d:
            a = make_adapter(Path(d) / 'state')
            if kinds_known:
                await a._refresh_kinds()
            # The first request is held while the others are waiting, so any of them could overtake it.
            order = []
            release = asyncio.Event()
            async def handle(event):
                if event.message_id == '001':
                    await release.wait()
                order.append(event.text)
                event._gateway_accepted = True
            a.handle_message = handle
            tasks = [a._schedule_message(message(f'{i:03}', 'room', body, who='agent-2', handle='peer'))
                     for i, body in enumerate(bodies, 1)]
            try:
                await asyncio.sleep(.05)
                release.set()
                await asyncio.wait_for(asyncio.gather(*tasks), 2)
            finally:
                await a._cancel_ingress()
            return order

    async def test_consecutive_peer_requests_in_one_room_are_all_delivered(self):
        bodies = ['@bot one', '@bot two', '@bot three']
        self.assertEqual(await self.run_in_order(bodies), bodies)

    async def test_peer_slash_text_keeps_its_place_in_the_room(self):
        bodies = ['@bot one', '@bot /etc/hosts を見て', '@bot three']
        self.assertEqual(await self.run_in_order(bodies), bodies)

    async def test_nothing_is_lost_when_the_kind_is_not_known_yet(self):
        bodies = ['@bot one', '@bot /etc/hosts を見て', '@bot three']
        self.assertCountEqual(await self.run_in_order(bodies, kinds_known=False), bodies)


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
