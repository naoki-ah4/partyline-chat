import asyncio
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import test_adapter
from gateway.config import Platform
from gateway.platforms.base import BasePlatformAdapter


class FifoIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_gateway_holds_room_fifo_but_other_room_runs(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state')
            BasePlatformAdapter.__init__(a, SimpleNamespace(extra={}), Platform.TELEGRAM)
            del a.handle_message
            a.ws = None
            a.working = set()
            a.online = asyncio.Event()
            a.ingress_jobs = set()
            a.room_jobs = {}
            started = []
            release = asyncio.Event()
            async def handler(event):
                started.append(event.message_id)
                if event.message_id == '001':
                    await release.wait()
                return None
            a.set_message_handler(handler)
            def msg(mid, room):
                return {'id': mid, 'roomId': room, 'author': {'id': 'human-id'}, 'body': 'hello'}
            tasks = [a._schedule_message(msg('001', 'one')),
                     a._schedule_message(msg('002', 'one')),
                     a._schedule_message(msg('003', 'two'))]
            try:
                async with asyncio.timeout(2):
                    while len(started) < 2:
                        await asyncio.sleep(.01)
                self.assertEqual(set(started), {'001', '003'})
                self.assertEqual([m['id'] for m in a.store.pending()], ['002'])
                release.set()
                async with asyncio.timeout(2):
                    while '002' not in started:
                        await asyncio.sleep(.01)
                self.assertLess(started.index('001'), started.index('002'))
            finally:
                release.set()
                await a._cancel_ingress()
                await a.cancel_background_tasks()

    async def test_real_gateway_stop_bypasses_held_input(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state')
            BasePlatformAdapter.__init__(a, SimpleNamespace(extra={}), Platform.TELEGRAM)
            del a.handle_message
            a.ws = None
            a.working = set()
            a.online = asyncio.Event()
            a.ingress_jobs = set()
            a.room_jobs = {}
            entered = asyncio.Event()
            stopped = asyncio.Event()
            started = []
            async def handler(event):
                started.append(event.message_id)
                if event.message_id == '001':
                    entered.set()
                    try:
                        await asyncio.Event().wait()
                    finally:
                        stopped.set()
                return None
            a.set_message_handler(handler)
            def msg(mid, body):
                return {'id': mid, 'roomId': 'one', 'author': {'id': 'human-id'}, 'body': body}
            try:
                a._schedule_message(msg('001', 'first'))
                await asyncio.wait_for(entered.wait(), 2)
                a._schedule_message(msg('002', 'second'))
                a._schedule_message(msg('003', '/stop'))
                await asyncio.wait_for(stopped.wait(), 2)
                async with asyncio.timeout(2):
                    while '002' not in started:
                        await asyncio.sleep(.01)
                self.assertLess(started.index('003'), started.index('002'))
            finally:
                await a._cancel_ingress()
                await a.cancel_background_tasks()
