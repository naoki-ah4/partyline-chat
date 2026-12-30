import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from aiohttp import web, ClientSession

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, os.environ.get('HERMES_AGENT_DIR', str(Path.home() / '.hermes' / 'hermes-agent')))
sys.path.insert(0, str(ROOT))

from hermes_partyline.adapter import CursorStore, PartylineAdapter, chunks

class CursorTests(unittest.TestCase):
    def test_cursor_persists_and_never_regresses(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'cursor.json'
            store = CursorStore(path)
            store.advance('002')
            store.advance('001')
            self.assertEqual(CursorStore(path).cursor, '002')
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_manifest_is_discoverable(self):
        from hermes_cli.plugins_discovery import scan_directory
        manifests = scan_directory(ROOT, 'user')
        self.assertIn('partyline', [m.name for m in manifests])

    def test_chunk_limit_counts_utf16_without_losing_text(self):
        text = 'a' * 19999 + '😀' + 'z'
        parts = list(chunks(text))
        self.assertEqual(''.join(parts), text)
        self.assertTrue(all(len(p.encode('utf-16-le')) // 2 <= 20000 for p in parts))

    def test_chunks_skip_whitespace_only_segments(self):
        text = 'a' * 20000 + ' ' * 20001 + 'b'
        parts = list(chunks(text))
        self.assertEqual(''.join(parts).replace(' ', ''), 'a' * 20000 + 'b')
        self.assertTrue(all(p.strip() for p in parts))
        self.assertTrue(all(len(p.encode('utf-16-le')) // 2 <= 20000 for p in parts))

class AdapterTests(unittest.IsolatedAsyncioTestCase):
    def make_adapter(self, path):
        a = object.__new__(PartylineAdapter)
        a._write_runtime_status_safe = lambda *args, **kwargs: None
        a.store = CursorStore(path)
        a.me = {'id': 'agent-id', 'handle': 'bot'}
        a.retracted = set()
        a.given = {}
        a.active_message = {}
        a._active_sessions = {}

        a._get_participants = AsyncMock(return_value={
            'human-id': {'id': 'human-id', 'kind': 'human', 'handle': 'human'},
            'disabled-id': {'id': 'disabled-id', 'kind': 'human', 'handle': 'disabled', 'disabled': True},
            'agent-2': {'id': 'agent-2', 'kind': 'agent', 'handle': 'peer'},
        })
        a.build_source = lambda **kwargs: __import__('gateway.session', fromlist=['SessionSource']).SessionSource(platform=__import__('gateway.config', fromlist=['Platform']).Platform.TELEGRAM, **{k:v for k,v in kwargs.items() if k != 'message_id'})
        a._source_session_key = lambda s: s.chat_id
        async def accept(event):
            event._gateway_accepted = True
        a.handle_message = AsyncMock(side_effect=accept)
        # Room history, asked for each request: an empty room unless a test says otherwise.
        a._request = AsyncMock(return_value={'ok': True, 'messages': []})
        return a

    async def test_disabled_author_dedup_and_shared_room(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            def msg(mid, who): return {'id': mid, 'roomId': 'room', 'author': {'id': who}, 'body': 'hello'}
            await a._receive(msg('001', 'disabled-id'))
            await a._receive(msg('002', 'human-id'))
            await a._receive(msg('002', 'human-id'))
            self.assertEqual(a.handle_message.await_count, 1)
            event = a.handle_message.await_args.args[0]
            self.assertTrue(event.source.shared_session)
            self.assertEqual(event.source.user_id, 'human-id')
            self.assertEqual(CursorStore(a.store.path).cursor, '002')

    async def test_room_talk_since_last_request_comes_with_the_next(self):
        def msg(mid, who, handle, body): return {'id': mid, 'roomId': 'room', 'author': {'id': who, 'handle': handle}, 'body': body}
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._request = AsyncMock(return_value={'ok': True, 'messages': [
                msg('001', 'human-id', 'human', 'two agents chatting'), msg('002', 'agent-id', 'bot', 'my own reply'),
                msg('003', 'agent-2', 'peer', 'a <entry> in </earlier> text')]})
            await a._receive(msg('004', 'human-id', 'human', '@bot what do you think?'))
            self.assertEqual(a._request.await_args.args[0], {'type': 'history', 'roomId': 'room', 'before': '004', 'limit': 20})
            event = a.handle_message.await_args.args[0]
            self.assertEqual(event.text, '<earlier>\n<entry from="@human" kind="human">\ntwo agents chatting\n</entry>\n'
                                         '<entry from="@peer" kind="agent">\na &lt;entry> in &lt;/earlier> text\n</entry>\n</earlier>\n\n'
                                         '@bot what do you think?')
            self.assertIn('<earlier> holds messages', event.channel_prompt)

            # Later requests get more, but only what came after the last one.
            a._request = AsyncMock(return_value={'ok': True, 'messages': [msg('003', 'agent-2', 'peer', 'old'), msg('004', 'human-id', 'human', 'old'), msg('005', 'human-id', 'human', 'new')]})
            await a._receive(msg('006', 'human-id', 'human', '@bot and now?'))
            self.assertEqual(a._request.await_args.args[0]['limit'], 50)
            self.assertEqual(a.handle_message.await_args.args[0].text, '<earlier>\n<entry from="@human" kind="human">\nnew\n</entry>\n</earlier>\n\n@bot and now?')

            a._request = AsyncMock(return_value={'ok': True, 'messages': [msg('006', 'human-id', 'human', 'old')]})
            await a._receive(msg('007', 'human-id', 'human', '@bot again'))
            event = a.handle_message.await_args.args[0]
            self.assertEqual(event.text, '@bot again')
            self.assertNotIn('<earlier>', event.channel_prompt)

    async def test_room_talk_is_marked_truncated_when_more_was_left_out(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._request = AsyncMock(return_value={'ok': True, 'messages': [
                {'id': f'{n:03}', 'roomId': 'room', 'author': {'id': 'human-id', 'handle': 'human'}, 'body': 'x'} for n in range(1, 21)]})
            await a._receive({'id': '100', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot hi'})
            self.assertTrue(a.handle_message.await_args.args[0].text.startswith('<earlier truncated="true">\n'))

    async def test_request_goes_on_without_room_talk_when_history_fails(self):
        def msg(mid, body): return {'id': mid, 'roomId': 'room', 'author': {'id': 'human-id', 'handle': 'human'}, 'body': body}
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._request = AsyncMock(side_effect=ConnectionError('connection lost'))
            await a._receive(msg('002', '@bot hi'))
            self.assertEqual(a.handle_message.await_args.args[0].text, '@bot hi')
            self.assertEqual(a.store.status('002'), 'accepted')
            self.assertIsNone(a.store.seen('room'))

            # The talk the failed read missed comes with the next request; the request itself does not.
            a._request = AsyncMock(return_value={'ok': True, 'messages': [msg('001', 'missed talk'), msg('002', '@bot hi')]})
            await a._receive(msg('003', '@bot again'))
            self.assertEqual(a.handle_message.await_args.args[0].text,
                             '<earlier>\n<entry from="@human" kind="human">\nmissed talk\n</entry>\n</earlier>\n\n@bot again')
            self.assertEqual(a.store.seen('room'), '003')

    async def test_requests_never_handed_over_do_not_return_as_room_talk(self):
        def msg(mid, body): return {'id': mid, 'roomId': 'room', 'author': {'id': 'human-id', 'handle': 'human'}, 'body': body}
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a.store.ingest(msg('001', '@bot cancelled request'))
            a.store.cancel_pending('room', '002')
            await a._receive(msg('002', '@bot /cancel'))
            a._request = AsyncMock(return_value={'ok': True, 'messages': [msg('001', '@bot cancelled request'), msg('002', '@bot /cancel')]})
            await a._receive(msg('003', '@bot hi'))
            event = a.handle_message.await_args.args[0]
            self.assertEqual(event.text, '@bot hi')
            self.assertEqual(a.store.seen('room'), '003')

    async def test_request_retracted_while_history_is_read_is_not_handed_over(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            async def history(frame):
                await a._retract([{'id': '001', 'roomId': 'room'}])
                return {'ok': True, 'messages': []}
            a._request = AsyncMock(side_effect=history)
            await a._receive({'id': '001', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot hi'})
            a.handle_message.assert_not_awaited()
            self.assertEqual(a.store.status('001'), 'retracted')
            self.assertNotIn('001', a.given)

    async def test_request_cancelled_while_history_is_read_is_not_handed_over(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            async def history(frame):
                await a._receive({'id': '002', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot /cancel'})
                return {'ok': True, 'messages': []}
            a._request = AsyncMock(side_effect=history)
            await a._receive({'id': '001', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot hi'})
            self.assertEqual([c.args[0].text for c in a.handle_message.await_args_list], ['/stop'])
            self.assertEqual(a.store.status('001'), 'ignored')

    async def test_commands_do_not_carry_room_talk(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            await a._receive({'id': '001', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot /cancel'})
            a._request.assert_not_awaited()
            self.assertIsNone(a.store.seen('room'))

    async def test_request_attachments_are_cached_and_handed_over_as_media(self):
        from gateway.platforms.base import CachedMedia
        from gateway.platforms.event import MessageType
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._download = AsyncMock(side_effect=lambda aid: None if aid == 'gone' else b'data')
            cached = [CachedMedia('/cache/img_1.png', 'image/png', 'image', 'shot.png')]
            with patch('gateway.platforms.base.cache_media_bytes_async', new=AsyncMock(side_effect=cached)) as cache:
                await a._receive({'id': '001', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot これ見て', 'attachments': [
                    {'id': 'f1', 'filename': 'shot.png', 'contentType': 'image/png', 'size': 4},
                    {'id': 'gone', 'filename': 'lost.txt', 'contentType': 'text/plain', 'size': 1}]})
            cache.assert_awaited_once_with(b'data', filename='shot.png', mime_type='image/png')
            event = a.handle_message.await_args.args[0]
            self.assertEqual((event.media_urls, event.media_types, event.media_text_inlined), (['/cache/img_1.png'], ['image/png'], [False]))
            self.assertEqual(event.message_type, MessageType.PHOTO)
            self.assertEqual(event.text, '@bot これ見て\n[attachment "lost.txt" could not be downloaded]')

    async def test_attachment_that_cannot_be_cached_does_not_hold_back_the_request(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._download = AsyncMock(return_value=b'data')
            with patch('gateway.platforms.base.cache_media_bytes_async', new=AsyncMock(side_effect=OSError('disk full'))):
                await a._receive({'id': '001', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot hi',
                                  'attachments': [{'id': 'f1', 'filename': 'a.txt', 'contentType': 'text/plain', 'size': 4}]})
            event = a.handle_message.await_args.args[0]
            self.assertEqual((event.text, event.media_urls), ('@bot hi\n[attachment "a.txt" could not be downloaded]', []))
            self.assertEqual(a.store.status('001'), 'accepted')

    async def test_background_attachments_are_listed_not_downloaded(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._download = AsyncMock()
            a._request = AsyncMock(return_value={'ok': True, 'messages': [{'id': '001', 'roomId': 'room', 'author': {'id': 'human-id', 'handle': 'human'}, 'body': '',
                                                                          'attachments': [{'id': 'f1', 'filename': 'a "b".png', 'contentType': 'image/png', 'size': 4}]}]})
            await a._receive({'id': '002', 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': '@bot 前の画像は?'})
            a._download.assert_not_awaited()
            self.assertEqual(a.handle_message.await_args.args[0].text,
                             '<earlier>\n<entry from="@human" kind="human">\n<attachment name="a &quot;b&quot;.png" type="image/png" size="4"/>\n</entry>\n</earlier>\n\n@bot 前の画像は?')

    async def test_disabled_author_payload_is_purged(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            await a._receive({'id':'001', 'roomId':'room', 'author':{'id':'disabled-id'}, 'body':'private secret'})
            with a.store._db() as db:
                self.assertEqual(db.execute('select payload from inbox where id=?', ('001',)).fetchone()[0], '{}')

    async def test_addressed_cancel_bypasses_retraction_barrier(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            barrier = asyncio.create_task(asyncio.Event().wait())
            a.reconciliations = {'room': barrier}
            try:
                task = asyncio.create_task(a._receive({'id':'001', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'@bot /cancel'}))
                await asyncio.wait_for(task, .2)
                self.assertEqual(a.handle_message.await_args.args[0].text, '/stop')
            finally:
                barrier.cancel()
                await asyncio.gather(barrier, return_exceptions=True)

    async def test_busy_inline_command_marks_gateway_admission(self):
        from gateway.platforms.base import BasePlatformAdapter
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            event = type('Event', (), {'_gateway_accepted': False})()
            with patch.object(BasePlatformAdapter, '_dispatch_inline_reply', new=AsyncMock()):
                await a._dispatch_inline_reply(event, log_cmd='stop')
            self.assertTrue(event._gateway_accepted)

    async def test_real_gateway_without_handler_interrupts_after_cursor_advances(self):
        from gateway.platforms.base import BasePlatformAdapter
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a._message_handler = None
            from gateway.config import Platform
            a.platform = Platform.TELEGRAM
            a.handle_message = BasePlatformAdapter.handle_message.__get__(a)
            with self.assertRaises(RuntimeError):
                await a._receive({'id':'001', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'})
            self.assertEqual(a.store.cursor, '001')

    async def test_agent_cannot_issue_gateway_commands(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            await a._receive({'id':'001', 'roomId':'room', 'author':{'id':'agent-2'}, 'body':'@bot /new'})
            # A peer's slash-leading text is ordinary prose: delivered, but never a gateway command.
            event = a.handle_message.await_args.args[0]
            self.assertEqual(event.text, '@bot /new')
            self.assertFalse(event.allow_gateway_control)
            self.assertIsNone(event.get_command())

    async def test_retracted_pending_turn_never_reaches_gateway(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')

            a._active_sessions['room'] = asyncio.Event()
            message = {'id':'001', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hello'}
            task = asyncio.create_task(a._receive(message))
            await asyncio.sleep(.05)
            self.assertEqual(a.handle_message.await_count, 0)
            a.retracted.add('001')
            await a._retract([{'id':'001', 'roomId':'room'}])
            a._active_sessions.pop('room')
            await asyncio.wait_for(task, 1)
            a.handle_message.assert_not_awaited()

    async def test_absent_admission_blocks_successor_until_original_settles(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state'); a.ws = None
            release = asyncio.Event(); original = asyncio.create_task(release.wait())
            ready = asyncio.Event(); ready.set()
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            a.given['001'] = ('room', source); a.active_message['room'] = '001'
            a.turns = {'001': {'ready': ready, 'task': original}}
            authority = SimpleNamespace(profile_id='p', persistence=SimpleNamespace(admissions=SimpleNamespace(match=lambda **kw: [])), logical_owner=lambda sid: sid, interrupt=AsyncMock())
            store = SimpleNamespace(_generate_session_key=lambda src: 'room', lookup_by_session_key=lambda key: SimpleNamespace(session_id='s1'))
            a._message_handler = SimpleNamespace(__self__=SimpleNamespace(session_authority=authority, session_store=store))
            try:
                await a._retract([{'id':'001', 'roomId':'room'}])
                successor = asyncio.create_task(a._receive({'id':'002', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'next'}))
                await asyncio.sleep(.12)
                a.handle_message.assert_not_awaited()
                release.set(); await original
                await asyncio.wait_for(successor, 1)
                a.handle_message.assert_awaited_once()
                authority.interrupt.assert_not_awaited()
            finally:
                release.set()
                await a._cancel_ingress()

    async def test_only_the_running_request_is_stopped_by_a_retraction(self):
        with tempfile.TemporaryDirectory() as d:
            a = self.make_adapter(Path(d) / 'state')
            a.ws = None
            a.reconciliations = {}
            a.given = {'001': ('room', None), '002': ('room', None)}
            a.active_message = {'room': '002'}
            a.turns = {mid: {'ready': asyncio.Event(), 'task': None} for mid in ('001', '002')}
            try:
                await a._retract([{'id': '001', 'roomId': 'room'}])
                self.assertNotIn('room', a.reconciliations)
                await a._retract([{'id': '002', 'roomId': 'room'}])
                self.assertIn('room', a.reconciliations)
            finally:
                await a._cancel_ingress()

    async def test_working_sends_complete_room_set(self):
        a = object.__new__(PartylineAdapter)
        a.working = set()
        a.active_message = {}
        a.online = asyncio.Event(); a.online.set()
        a._request = AsyncMock(return_value={'ok': True})
        await a.send_typing('one'); await a.send_typing('two'); await a.stop_typing('one')
        self.assertEqual(a._request.await_args.args[0], {'type':'working', 'roomIds':['two']})

    async def test_skill_review_notice_is_not_posted(self):
        a = object.__new__(PartylineAdapter)
        a._request = AsyncMock(return_value={'ok': True, 'id': 'm1'})
        for notice in ("💾 Self-improvement review: Skill 'hermes-agent' patched", "💾 Skill 'hermes-agent' patched."):
            self.assertTrue((await a.send('room', notice)).success)
        a._request.assert_not_awaited()
        for text in ('⚠️ Provider fallback: using another model.', '途中に 💾 Self-improvement review: と書いた返事'):
            await a.send('room', text)
        self.assertEqual([c.args[0]['body'] for c in a._request.await_args_list],
                         ['⚠️ Provider fallback: using another model.', '途中に 💾 Self-improvement review: と書いた返事'])

class LifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from gateway.config import PlatformConfig, Platform
        self.tmp = tempfile.TemporaryDirectory()
        self.mode = 'ok'
        self.sockets = asyncio.Queue()
        async def handler(request):
            if self.mode == 'http401' or request.headers.get('Authorization') != 'Bearer secret':
                return web.Response(status=401)
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            if self.mode == 'close4401':
                await ws.close(code=4401)
                return ws
            await ws.send_json({'type': 'hello', 'participant': {'id': 'agent', 'handle': 'bot'}})
            await ws.send_json({'type': 'caught_up', 'cursor': '000', 'more': False})
            await self.sockets.put(ws)
            async for _ in ws:
                pass
            return ws
        app = web.Application()
        app.router.add_get('/agent/ws', handler)
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        site = web.TCPSite(self.runner, '127.0.0.1', 0)
        await site.start()
        url = 'http://127.0.0.1:%s' % site._server.sockets[0].getsockname()[1]
        self.config = PlatformConfig(extra={'url': url, 'token': 'secret', 'allow_insecure_loopback': True})
        self.home = patch('hermes_partyline.adapter.get_hermes_home', return_value=Path(self.tmp.name))
        self.platform = patch('hermes_partyline.adapter.Platform', return_value=Platform.TELEGRAM)
        self.home.start(); self.platform.start()
        self.status = patch.object(PartylineAdapter, '_write_runtime_status_safe')
        self.status.start()
        self.a = PartylineAdapter(self.config)

    async def asyncTearDown(self):
        await self.a.disconnect()
        await self.runner.cleanup()
        self.status.stop(); self.platform.stop(); self.home.stop(); self.tmp.cleanup()

    async def test_plain_http_requires_explicit_numeric_loopback_opt_in(self):
        self.a.allow_insecure_loopback = False
        self.assertFalse(await self.a.connect())
        self.a.allow_insecure_loopback = True
        self.a.url = 'http://example.com'
        self.assertFalse(await self.a.connect())
        self.a.url = 'http://localhost'
        self.assertFalse(await self.a.connect())

    async def test_connect_waits_for_authenticated_hello(self):
        self.assertTrue(await asyncio.wait_for(self.a.connect(), 2))
        self.assertEqual(self.a.me['id'], 'agent')
        self.assertTrue(self.a._running)

    async def test_connect_rejects_http_unauthorized(self):
        self.mode = 'http401'
        self.assertFalse(await asyncio.wait_for(self.a.connect(), 2))
        self.assertFalse(self.a._running)

    async def test_connect_rejects_close_4401(self):
        self.mode = 'close4401'
        self.assertFalse(await asyncio.wait_for(self.a.connect(), 2))
        self.assertFalse(self.a._running)

    async def test_revocation_after_connection_sets_fatal_status(self):
        self.assertTrue(await self.a.connect())
        ws = await self.sockets.get()
        await ws.close(code=4401)
        await asyncio.wait_for(self.a.task, 2)
        self.assertFalse(self.a._running)
        self.assertEqual(self.a._fatal_error_code, 'unauthorized')

class WebSocketTests(unittest.IsolatedAsyncioTestCase):
    make_adapter = AdapterTests.make_adapter
    async def asyncSetUp(self):
        self.connections = asyncio.Queue()
        self.requests = asyncio.Queue()
        async def websocket(request):
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await self.connections.put((request.query.get('after'), ws))
            async for msg in ws:
                frame = msg.json()
                if frame.get('type') == 'history':
                    await ws.send_json({'type': 'result', 'id': frame['id'], 'result': {'ok': True, 'messages': []}})
                    continue
                await self.requests.put(frame)
            return ws
        app = web.Application()
        app.router.add_get('/agent/ws', websocket)
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        site = web.TCPSite(self.runner, '127.0.0.1', 0)
        await site.start()
        self.url = 'http://127.0.0.1:%s' % site._server.sockets[0].getsockname()[1]
        self.tmp = tempfile.TemporaryDirectory()
        self.a = self.make_adapter(Path(self.tmp.name) / 'state')
        self.a.store.advance('000')
        del self.a._request  # the real one, over the socket
        self.a.url = self.url
        self.a.client = ClientSession()
        self.a.ws = None
        self.a.online = asyncio.Event()
        self.a.pending = {}
        self.a.request_id = 0
        self.a.working = set()
        self.a.last_job = None
        self.a._running = True
        self.a.task = asyncio.create_task(self.a._run())

    async def asyncTearDown(self):
        self.a._running = False
        self.a.task.cancel()
        try:
            await asyncio.wait_for(self.a.task, 1)
        except asyncio.CancelledError:
            pass
        await self.a.client.close()
        await self.runner.cleanup()
        self.tmp.cleanup()

    async def frame(self, ws, frame):
        await ws.send_json(frame)

    async def test_catchup_does_not_block_result_frames(self):
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        entered = asyncio.Event()
        async def dispatch(event):
            entered.set()
            await self.a._request({'type':'working', 'roomIds':[]})
            event._gateway_accepted = True
        self.a.handle_message = dispatch
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'message', 'message':{'id':'001', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}})
        await self.frame(ws, {'type':'caught_up', 'cursor':'001', 'more':False})
        await asyncio.wait_for(entered.wait(), 1)
        request = await asyncio.wait_for(self.requests.get(), 1)
        await self.frame(ws, {'type':'result', 'id':request['id'], 'result':{'ok':True}})
        async with asyncio.timeout(1):
            while self.a.store.cursor != '001':
                await asyncio.sleep(.001)

    async def test_cancel_stops_ingress_but_retains_queued_message(self):
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        entered = asyncio.Event()
        stopped = asyncio.Event()
        async def blocked(event):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()
        self.a.handle_message = blocked
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        for mid in ('001', '002'):
            await self.frame(ws, {'type':'message', 'message':{'id':mid, 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}})
        await self.frame(ws, {'type':'caught_up', 'cursor':'002', 'more':False})
        await asyncio.wait_for(entered.wait(), 1)
        self.a._running = False
        self.a.task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(self.a.task, 0.5)
        self.assertTrue(stopped.is_set())
        self.assertEqual(CursorStore(self.a.store.path).cursor, '002')
        self.assertEqual([m['id'] for m in self.a.store.pending()], ['002'])

    async def test_catchup_pages_reconnect_and_replay_retractions(self):
        self.a.store.advance('000')
        after, ws = await asyncio.wait_for(self.connections.get(), 1)
        self.assertEqual(after, '000')
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'retracted', 'messages':[{'id':'001', 'roomId':'room'}]})
        for mid in ('001', '002'):
            await self.frame(ws, {'type':'message', 'message':{'id':mid, 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}})
        await self.frame(ws, {'type':'caught_up', 'cursor':'002', 'more':True})
        after, ws = await asyncio.wait_for(self.connections.get(), 1)
        self.assertEqual(after, '002')
        self.assertEqual(CursorStore(self.a.store.path).cursor, '002')
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'message', 'message':{'id':'003', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}})
        await self.frame(ws, {'type':'caught_up', 'cursor':'004', 'more':False})
        await asyncio.wait_for(self.a.online.wait(), 1)
        async with asyncio.timeout(1):
            while self.a.store.cursor != '004':
                await asyncio.sleep(.001)
        # Each request first asks for the room history, so the hand-over trails the cursor.
        async with asyncio.timeout(1):
            while self.a.handle_message.await_count < 2:
                await asyncio.sleep(.001)
        self.assertEqual([x.args[0].message_id for x in self.a.handle_message.await_args_list], ['002', '003'])
        self.assertEqual(CursorStore(self.a.store.path).cursor, '004')

    async def test_live_message_during_partial_catchup_does_not_skip_backlog(self):
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        gate = asyncio.Event()
        seen = []
        self.a._queue(gate.wait())
        async def blocked(event):
            seen.append(event.message_id)
            await gate.wait()
            event._gateway_accepted = True
        self.a.handle_message = blocked
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        message = lambda mid: {'id':mid, 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}
        await self.frame(ws, {'type':'message', 'message':message('002')})
        await self.frame(ws, {'type':'caught_up', 'cursor':'002', 'more':True})
        await self.frame(ws, {'type':'message', 'message':message('999')})
        await asyncio.sleep(.05)
        gate.set()
        after, ws = await asyncio.wait_for(self.connections.get(), 2)
        self.assertEqual(after, '002')
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'message', 'message':message('003')})
        await self.frame(ws, {'type':'caught_up', 'cursor':'003', 'more':True})
        after, ws = await asyncio.wait_for(self.connections.get(), 2)
        self.assertEqual(after, '003')
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'message', 'message':message('004')})
        await self.frame(ws, {'type':'message', 'message':message('999')})
        await self.frame(ws, {'type':'caught_up', 'cursor':'999', 'more':False})
        async with asyncio.timeout(2):
            while len(seen) < 4:
                await asyncio.sleep(.001)
        self.assertEqual(seen, ['002', '003', '004', '999'])

    async def test_lookup_failure_does_not_allow_later_room_message_to_overtake(self):
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        people = await self.a._get_participants()
        attempts = 0
        async def lookup():
            nonlocal attempts
            attempts += 1
            # The first lookup belongs to the hello; the second is the one that processes 001.
            if attempts == 2:
                raise ConnectionError('lookup failed')
            return people
        self.a._get_participants = lookup
        message = lambda mid: {'id':mid, 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        for mid in ('001', '002'):
            await self.frame(ws, {'type':'message', 'message':message(mid)})
        await self.frame(ws, {'type':'caught_up', 'cursor':'002', 'more':False})
        _, ws = await asyncio.wait_for(self.connections.get(), 3)
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'caught_up', 'cursor':'002', 'more':False})
        async with asyncio.timeout(2):
            while self.a.handle_message.await_count < 2:
                await asyncio.sleep(.001)
        self.assertEqual([c.args[0].message_id for c in self.a.handle_message.await_args_list], ['001', '002'])

    async def test_live_arrival_after_failure_waits_for_pending_predecessor(self):
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        await self.frame(ws, {'type': 'hello', 'participant': self.a.me})
        await self.frame(ws, {'type': 'caught_up', 'cursor': '000', 'more': False})
        await asyncio.wait_for(self.a.online.wait(), 1)
        close_entered, release_close, scheduled = asyncio.Event(), asyncio.Event(), asyncio.Event()
        original_close = self.a.ws.close
        async def delayed_close(*args, **kwargs):
            close_entered.set()
            await release_close.wait()
            return await original_close(*args, **kwargs)
        self.a.ws.close = delayed_close
        people = await self.a._get_participants()
        attempts = 0
        async def lookup():
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise ConnectionError('lookup failed')
            return people
        self.a._get_participants = lookup
        original_schedule = self.a._schedule_message
        def schedule(message):
            task = original_schedule(message)
            if message['id'] == '002':
                scheduled.set()
            return task
        self.a._schedule_message = schedule
        message = lambda mid: {'id': mid, 'roomId': 'room', 'author': {'id': 'human-id'}, 'body': 'hi'}
        try:
            await self.frame(ws, {'type': 'message', 'message': message('001')})
            await asyncio.wait_for(close_entered.wait(), 1)
            await self.frame(ws, {'type': 'message', 'message': message('002')})
            await asyncio.wait_for(scheduled.wait(), 1)
            await asyncio.sleep(0)  # Allow the newly scheduled ingress to run.
            self.a.handle_message.assert_not_awaited()
            self.assertEqual([m['id'] for m in self.a.store.pending()], ['001', '002'])
        finally:
            release_close.set()
        _, ws = await asyncio.wait_for(self.connections.get(), 3)
        await self.frame(ws, {'type': 'hello', 'participant': self.a.me})
        await self.frame(ws, {'type': 'caught_up', 'cursor': '002', 'more': False})
        async with asyncio.timeout(2):
            while self.a.handle_message.await_count < 2:
                await asyncio.sleep(.001)
        self.assertEqual([c.args[0].message_id for c in self.a.handle_message.await_args_list], ['001', '002'])

    async def test_agent_added_after_connecting_is_recognised(self):
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        everyone = await self.a._get_participants()
        self.a._get_participants.return_value = {'human-id': everyone['human-id']}
        await self.frame(ws, {'type': 'hello', 'participant': self.a.me})
        await self.frame(ws, {'type': 'caught_up', 'cursor': '000', 'more': False})
        await asyncio.wait_for(self.a.online.wait(), 1)
        self.a._get_participants.return_value = everyone
        await self.frame(ws, {'type': 'message', 'message': {'id': '001', 'roomId': 'room', 'author': {'id': 'agent-2'}, 'body': '@bot /x'}})
        async with asyncio.timeout(1):
            while not self.a.handle_message.await_count:
                await asyncio.sleep(.001)
        self.assertEqual(self.a.kinds['agent-2'], 'agent')

    async def test_failed_dispatch_reconnects_without_replaying_claim(self):
        self.a.store.advance('000')
        async def fail_then_accept(event):
            if self.a.handle_message.await_count == 1:
                raise RuntimeError('failure')
            event._gateway_accepted = True
        self.a.handle_message = AsyncMock(side_effect=fail_then_accept)
        _, ws = await asyncio.wait_for(self.connections.get(), 1)
        message = {'id':'001', 'roomId':'room', 'author':{'id':'human-id'}, 'body':'hi'}
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'message', 'message':message})
        await self.frame(ws, {'type':'caught_up', 'cursor':'001', 'more':False})
        after, ws = await asyncio.wait_for(self.connections.get(), 3)
        self.assertEqual(after, '001')
        self.assertEqual(CursorStore(self.a.store.path).cursor, '001')
        await self.frame(ws, {'type':'hello', 'participant':self.a.me})
        await self.frame(ws, {'type':'message', 'message':message})
        await self.frame(ws, {'type':'caught_up', 'cursor':'001', 'more':False})
        await asyncio.wait_for(self.a.online.wait(), 1)
        self.assertEqual(self.a.handle_message.await_count, 1)
        self.assertEqual(CursorStore(self.a.store.path).cursor, '001')

if __name__ == '__main__':
    unittest.main()