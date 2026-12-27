import asyncio
import sys
import tempfile
import subprocess
import sqlite3
from contextlib import closing
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_adapter

class DurableTests(unittest.IsolatedAsyncioTestCase):
    async def test_gateway_exception_after_acceptance_is_not_replayed(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'state'
            a = test_adapter.AdapterTests().make_adapter(path)
            async def uncertain(event):
                event._gateway_accepted = True
                raise RuntimeError('injected crash')
            a.handle_message = AsyncMock(side_effect=uncertain)
            message = {'id':'001','roomId':'room','author':{'id':'human-id'},'body':'synthetic'}
            with self.assertRaises(RuntimeError):
                await a._receive(message)
            b = test_adapter.AdapterTests().make_adapter(path)
            await b._receive(message)
            b.handle_message.assert_not_awaited()

    async def test_gateway_send_wrapper_never_retries_uncertain_post(self):
        a = test_adapter.AdapterTests().make_adapter(Path(tempfile.mkdtemp()) / 'state')
        a._request = AsyncMock(side_effect=ConnectionError())
        result = await a._send_with_retry('room', 'synthetic', max_retries=0)
        self.assertFalse(result.success)
        self.assertEqual(a._request.await_count, 1)
class CrashTests(unittest.TestCase):
    def test_retraction_purges_payload_and_blocks_reingestion(self):
        from hermes_partyline.adapter import CursorStore
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'state'
            store = CursorStore(path)
            message = {'id':'001', 'body':'SECRET-RETRACTED-PAYLOAD'}
            store.ingest(message)
            store.retract('001')
            store.ingest(message)
            self.assertEqual(store.pending(), [])
            with closing(sqlite3.connect(path)) as db:
                self.assertNotIn('SECRET-RETRACTED-PAYLOAD', str(db.execute('SELECT * FROM inbox').fetchall()))
            self.assertNotIn(b'SECRET-RETRACTED-PAYLOAD', path.read_bytes())
    def test_process_exit_after_claim_never_returns_to_pending(self):
        from hermes_partyline.adapter import CursorStore
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'state'
            store = CursorStore(path)
            store.ingest({'id':'001','body':'synthetic'})
            code = "from hermes_partyline.adapter import CursorStore; import os,sys; s=CursorStore(sys.argv[1]); s.claim('001'); os._exit(73)"
            result = subprocess.run([sys.executable, '-c', code, str(path)], env={**__import__('os').environ, 'PYTHONPATH': __import__('os').pathsep.join(sys.path)})
            self.assertEqual(result.returncode, 73)
            reopened = CursorStore(path)
            self.assertEqual(reopened.interrupt_claims(), 1)
            self.assertEqual(reopened.pending(), [])
            self.assertFalse(reopened.claim('001'))

    def test_persisted_payload_survives_before_dispatch(self):
        from hermes_partyline.adapter import CursorStore
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / 'state'
            store = CursorStore(path)
            store.ingest({'id':'001','body':'synthetic'})
            store.advance('005')
            reopened = CursorStore(path)
            self.assertEqual(reopened.cursor, '005')
            self.assertEqual(reopened.pending(), [{'id':'001','body':'synthetic'}])

class CompletionRegression(unittest.IsolatedAsyncioTestCase):
    async def test_accepted_turn_is_interrupted_after_restart(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state')
            message = {'id':'001','roomId':'room','author':{'id':'human-id'},'body':'hello'}
            await a._receive(message)
            self.assertEqual(a.store.interrupt_claims(), 1)
            self.assertEqual(a.store.pending(), [])
            with a.store._db() as db:
                self.assertEqual(db.execute("SELECT status FROM inbox WHERE id='001'").fetchone()[0], 'interrupted')
            self.assertEqual(a.store.take_interruption_rooms(), ['room'])
            self.assertEqual(a.store.take_interruption_rooms(), [])

    async def test_aiohttp_connection_error_is_final(self):
        import aiohttp
        a = test_adapter.AdapterTests().make_adapter(Path(tempfile.mkdtemp()) / 'state')
        a._request = AsyncMock(side_effect=aiohttp.ClientConnectionError())
        result = await a._send_with_retry('room', 'hello', max_retries=1)
        self.assertFalse(result.success)
        self.assertIn('uncertain', result.error)
        self.assertEqual(a._request.await_count, 1)

    async def test_completed_work_not_reported_after_restart(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state')
            await a._receive({'id':'001','roomId':'room','author':{'id':'human-id'},'body':'hello'})
            event = a.handle_message.await_args.args[0]
            from unittest.mock import patch
            from gateway.platforms.base import BasePlatformAdapter
            with patch.object(BasePlatformAdapter, 'on_processing_complete', new=AsyncMock()):
                await a.on_processing_complete(event, None)
            a.store.interrupt_claims()
            self.assertEqual(a.store.take_interruption_rooms(), [])

    async def test_interruption_notice_is_posted_once_per_room(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state')
            for mid in ('001','002'):
                a.store.ingest({'id':mid,'roomId':'room'})
                a.store.claim(mid, 'room')
            a.store.interrupt_claims()
            from gateway.platforms.base import SendResult
            a.send = AsyncMock(return_value=SendResult(success=True))
            await a._report_interruptions(); await a._report_interruptions()
            self.assertEqual(a.send.await_count, 1)
            self.assertEqual(a.send.await_args.args[0], 'room')
            self.assertNotIn('restart', a.send.await_args.args[1].lower())
            self.assertIn('interrupted', a.send.await_args.args[1].lower())
