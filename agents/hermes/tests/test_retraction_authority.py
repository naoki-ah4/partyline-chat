import asyncio
import json
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace

import test_adapter
from gateway.session_authority import SessionAuthority, LiveSession


@dataclass
class Row:
    principal_id: str
    admission_id: str = 'a1'
    target_session_id: str = 's1'
    seq: int = 1
    status: str = 'started'
    outcome: str | None = None
    owner_epoch: int = 1
    generation: int = 7


class Agent:
    def __init__(self):
        self.stop = asyncio.Event()
    def hard_interrupt(self):
        self.stop.set()


class AsyncAdmissions:
    """Async view of a synchronous fake ledger.

    Hermes 1.0.6 reaches admissions through ``store.aio`` on the
    receipt/cancel path; older releases use the synchronous methods only.
    Returning the same objects from both views keeps one fake valid on both.
    """

    def __init__(self, ledger):
        self._ledger = ledger

    async def get(self, *, admission_id):
        return self._ledger.get(admission_id=admission_id)

    async def list(self, *, session_id):
        return self._ledger.list(session_id=session_id)

    async def match(self, **kwargs):
        return self._ledger.match(**kwargs)

    async def cancel(self, **kwargs):
        raise AssertionError('unexpected async cancel in this test')


class RetractionAuthorityTests(unittest.IsolatedAsyncioTestCase):
    async def test_duplicate_principal_request_across_sessions_is_not_cancelled(self):
        from persistence import ProfileScope
        from persistence.sqlite import SQLiteBackend
        from persistence.conversation.sessions import NewSession
        with tempfile.TemporaryDirectory() as d:
            root = Path(d); scope = ProfileScope(profile_dir=root, name='test')
            backend = SQLiteBackend({scope.hermes_home_key: root / 'gateway.db'})
            store = backend.open(scope)
            for sid in ('s1', 's2'):
                store.sessions.create(NewSession(session_id=sid, source='telegram'))
            epoch = store.runtime.begin_epoch(instance_id='i')
            a = test_adapter.AdapterTests().make_adapter(root / 'inbox'); a.ws = None
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            principal = 'messaging:' + json.dumps([source.profile, source.platform.value, source.chat_id, source.thread_id, source.user_id], separators=(',', ':'))
            rows = [store.admissions.admit(epoch=epoch, principal_id=principal, session_id=sid, request_id='001', payload={'text': 'first'})[0] for sid in ('s1', 's2')]
            runner = SimpleNamespace(_draining=False)
            authority = SessionAuthority(runner, profile_id='p', instance_id='i', epoch=epoch, persistence=store)
            runner.session_authority = authority; a._message_handler = SimpleNamespace(__self__=runner)
            release = asyncio.Event(); original = asyncio.create_task(release.wait())
            ready = asyncio.Event(); ready.set()
            a.turns = {'001': {'ready': ready, 'task': original, 'session_id': 's1'}}
            a.given['001'] = ('room', source); a.active_message['room'] = '001'
            try:
                await a._retract([{'id': '001', 'roomId': 'room'}])
                await asyncio.sleep(.1)
                self.assertEqual([store.admissions.get(admission_id=row.admission_id).status for row in rows], ['queued', 'queued'])
            finally:
                release.set(); await original; await a._cancel_ingress(); backend.close()

    async def test_frozen_session_rotated_before_native_admission(self):
        from persistence import ProfileScope
        from persistence.sqlite import SQLiteBackend
        from persistence.conversation.sessions import NewSession
        with tempfile.TemporaryDirectory() as d:
            root = Path(d); scope = ProfileScope(profile_dir=root, name='test')
            backend = SQLiteBackend({scope.hermes_home_key: root / 'gateway.db'})
            store = backend.open(scope)
            for sid in ('s1', 's2'):
                store.sessions.create(NewSession(session_id=sid, source='telegram'))
            epoch = store.runtime.begin_epoch(instance_id='i')
            a = test_adapter.AdapterTests().make_adapter(root / 'inbox'); a.ws = None
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            principal = 'messaging:' + json.dumps([source.profile, source.platform.value, source.chat_id, source.thread_id, source.user_id], separators=(',', ':'))
            runner = SimpleNamespace(_draining=False, session_store=SimpleNamespace(_generate_session_key=lambda s: 'room', lookup_by_session_key=lambda k: SimpleNamespace(session_id='s2')))
            authority = SessionAuthority(runner, profile_id='p', instance_id='i', epoch=epoch, persistence=store)
            runner.session_authority = authority; authority._schedule = lambda ref: None
            authority.sessions['s2'] = LiveSession(source=None, route='room')
            authority.rotated_owners['s1'] = 'room'
            a._message_handler = SimpleNamespace(__self__=runner)
            successor = store.admissions.admit(epoch=epoch, principal_id=principal, session_id='s2', request_id='002', payload={'text': 'next'})[0]
            release = asyncio.Event(); original = asyncio.create_task(release.wait())
            ready = asyncio.Event(); ready.set()
            a.turns = {'001': {'ready': ready, 'task': original, 'session_id': 's1'}}
            a.given['001'] = ('room', source); a.active_message['room'] = '001'
            try:
                await a._retract([{'id': '001', 'roomId': 'room'}])
                row = authority._admit_native_write(principal_id=principal, session_id='s1', request_id='001', payload={'text': 'first'})
                self.assertEqual(row['target_session_id'], 's2')
                await asyncio.sleep(.2)
                self.assertEqual(store.admissions.get(admission_id=row['admission_id']).outcome, 'cancelled')
                self.assertEqual(store.admissions.get(admission_id=successor.admission_id).status, 'queued')
            finally:
                release.set(); await original; await a._cancel_ingress(); backend.close()

    async def test_first_turn_created_during_dispatch_retracts_original_not_successor(self):
        from persistence import ProfileScope
        from persistence.sqlite import SQLiteBackend
        from persistence.conversation.sessions import NewSession
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            scope = ProfileScope(profile_dir=root, name='test')
            backend = SQLiteBackend({scope.hermes_home_key: root / 'gateway.db'})
            store = backend.open(scope)
            epoch = store.runtime.begin_epoch(instance_id='i')
            a = test_adapter.AdapterTests().make_adapter(root / 'inbox'); a.ws = None
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            principal = 'messaging:' + json.dumps([source.profile, source.platform.value, source.chat_id, source.thread_id, source.user_id], separators=(',', ':'))
            current = [None]
            runner = SimpleNamespace(_draining=False, session_store=SimpleNamespace(_generate_session_key=lambda s: 'room', lookup_by_session_key=lambda k: SimpleNamespace(session_id=current[0]) if current[0] else None))
            authority = SessionAuthority(runner, profile_id='p', instance_id='i', epoch=epoch, persistence=store)
            runner.session_authority = authority
            authority._schedule = lambda ref: None
            a._message_handler = SimpleNamespace(__self__=runner)
            release = asyncio.Event(); original = asyncio.create_task(release.wait())
            ready = asyncio.Event(); ready.set()
            a.turns = {'001': {'ready': ready, 'task': original, 'session_id': None}}
            a.given['001'] = ('room', source); a.active_message['room'] = '001'
            try:
                await a._retract([{'id': '001', 'roomId': 'room'}])
                await asyncio.sleep(.08)
                store.sessions.create(NewSession(session_id='s1', source='telegram'))
                store.sessions.create(NewSession(session_id='s2', source='telegram'))
                row = store.admissions.admit(epoch=epoch, principal_id=principal, session_id='s1', request_id='001', payload={'text':'first'})[0]
                successor = store.admissions.admit(epoch=epoch, principal_id=principal, session_id='s2', request_id='002', payload={'text':'next'})[0]
                authority.sessions['s1'] = LiveSession(source=None, route='room')
                authority.sessions['s2'] = LiveSession(source=None, route='room')
                current[0] = 's2'
                await asyncio.wait_for(a.reconciliations['room'], 2)
                self.assertEqual(store.admissions.get(admission_id=row.admission_id).outcome, 'cancelled')
                self.assertEqual(store.admissions.get(admission_id=successor.admission_id).status, 'queued')
            finally:
                release.set(); await original; await a._cancel_ingress(); backend.close()

    async def test_cancelled_caller_late_native_commit_is_cancelled_exactly(self):
        import threading

        from persistence import ProfileScope
        from persistence.sqlite import SQLiteBackend
        from persistence.conversation.sessions import NewSession
        from gateway.session_runtime_workers import tracked_write
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            scope = ProfileScope(profile_dir=root, name='test')
            backend = SQLiteBackend({scope.hermes_home_key: root / 'gateway.db'})
            store = backend.open(scope)
            store.sessions.create(NewSession(session_id='s1', source='telegram'))
            epoch = store.runtime.begin_epoch(instance_id='i')
            a = test_adapter.AdapterTests().make_adapter(root / 'inbox'); a.ws = None
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            principal = 'messaging:' + json.dumps([source.profile, source.platform.value, source.chat_id, source.thread_id, source.user_id], separators=(',', ':'))
            runner = SimpleNamespace(_draining=False, session_store=SimpleNamespace(_generate_session_key=lambda s: 'room', lookup_by_session_key=lambda k: SimpleNamespace(session_id='s1')))
            successor = store.admissions.admit(epoch=epoch, principal_id=principal, session_id='s1', request_id='002', payload={'text': 'next'})[0]
            authority = SessionAuthority(runner, profile_id='p', instance_id='i', epoch=epoch, persistence=store)
            runner.session_authority = authority
            authority.sessions['s1'] = LiveSession(source=None, route='room')
            authority._schedule = lambda ref: None
            a._message_handler = SimpleNamespace(__self__=runner)
            entered = threading.Event(); release = threading.Event()
            write = authority._admit_native_write
            def paused():
                entered.set()
                if not release.wait(3):
                    raise TimeoutError('commit not released')
                return write(principal_id=principal, session_id='s1', request_id='001', payload={'text': 'first'})
            original = asyncio.create_task(tracked_write(authority, paused, ordered=True))
            ready = asyncio.Event(); ready.set()
            a.turns = {'001': {'ready': ready, 'task': original}}
            a.given['001'] = ('room', source); a.active_message['room'] = '001'
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                writer = next(iter(authority._mutation_tasks))
                await a._retract([{'id': '001', 'roomId': 'room'}])
                original.cancel()
                await asyncio.gather(original, return_exceptions=True)
                await asyncio.sleep(.1)
                self.assertIn('room', a.reconciliations)
                release.set()
                await writer
                await asyncio.wait_for(a.reconciliations['room'], 2)
                row = store.admissions.find(principal_id=principal, session_id='s1', request_id='001')
                self.assertEqual((row.status, row.outcome), ('terminal', 'cancelled'))
                self.assertEqual(store.admissions.get(admission_id=successor.admission_id).status, 'queued')
            finally:
                release.set()
                await a._cancel_ingress()
                backend.close()

    async def test_real_authority_delayed_admission_interrupts_exact_generation(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state')
            a.ws = None
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            principal = 'messaging:' + json.dumps([source.profile, source.platform.value, source.chat_id, source.thread_id, source.user_id], separators=(',', ':'))
            row = Row(principal)
            ledger = SimpleNamespace(row=None)
            ledger.find = lambda **kw: ledger.row if kw == {'principal_id': principal, 'session_id': 's1', 'request_id': '001'} else None
            ledger.match = lambda **kw: [ledger.row] if ledger.row else []
            ledger.get = lambda *, admission_id: ledger.row if admission_id == 'a1' else None
            ledger.list = lambda *, session_id: [ledger.row] if ledger.row and session_id == 's1' else []
            store = SimpleNamespace(admissions=ledger, aio=SimpleNamespace(admissions=AsyncAdmissions(ledger)), lineage=SimpleNamespace(lineage=lambda sid: [sid]), sessions=SimpleNamespace(get=lambda sid: SimpleNamespace(runtime_revision=1, runtime_generation=7)))
            runner = SimpleNamespace(session_store=SimpleNamespace(_generate_session_key=lambda source: 'room', lookup_by_session_key=lambda key: SimpleNamespace(session_id='s1')))
            authority = SessionAuthority(runner, profile_id='p', instance_id='i', epoch=1, persistence=store)
            runner.session_authority = authority
            authority.sessions['s1'] = LiveSession(source=None, route='room')
            agent = Agent(); authority.adopt_agent('s1', 7, agent)
            a._message_handler = SimpleNamespace(__self__=runner)
            original = asyncio.create_task(agent.stop.wait())
            ready = asyncio.Event(); ready.set()
            a.turns = {'001': {'ready': ready, 'task': original}}
            a.given['001'] = ('room', source); a.active_message['room'] = '001'
            try:
                await a._retract([{'id': '001', 'roomId': 'room'}])
                await asyncio.sleep(.08)
                self.assertFalse(agent.stop.is_set())
                ledger.row = row
                await asyncio.wait_for(original, 1)
                self.assertTrue(agent.stop.is_set())
                self.assertEqual(a.store.pending(), [])
                # A stale row must never interrupt a newer generation's adopted agent.
                await asyncio.sleep(0)
                successor_agent = Agent()
                store.sessions.get = lambda sid: SimpleNamespace(runtime_revision=1, runtime_generation=8)
                authority.adopt_agent('s1', 8, successor_agent)
                release = asyncio.Event()
                original2 = asyncio.create_task(release.wait())
                a.turns['001'] = {'ready': ready, 'task': original2}
                a.given['001'] = ('room', source); a.active_message['room'] = '001'
                await a._retract([{'id': '001', 'roomId': 'room'}])
                await asyncio.sleep(.12)
                self.assertFalse(successor_agent.stop.is_set())
                release.set(); await original2
            finally:
                original.cancel()
                await asyncio.gather(original, return_exceptions=True)
                await a._cancel_ingress()

    async def test_retraction_does_not_follow_changed_session_mapping(self):
        with tempfile.TemporaryDirectory() as d:
            a = test_adapter.AdapterTests().make_adapter(Path(d) / 'state'); a.ws = None
            source = a.build_source(chat_id='room', chat_name='room', chat_type='group', user_id='human-id', user_name='human', message_id='001')
            principal = 'messaging:' + json.dumps([source.profile, source.platform.value, source.chat_id, source.thread_id, source.user_id], separators=(',', ':'))
            current = ['s1']
            row = Row(principal, target_session_id='s2')
            ledger = SimpleNamespace(match=lambda **kw: [], get=lambda **kw: row, list=lambda **kw: [row])
            persistence = SimpleNamespace(admissions=ledger, lineage=SimpleNamespace(lineage=lambda sid: [sid]), sessions=SimpleNamespace(get=lambda sid: SimpleNamespace(runtime_revision=1, runtime_generation=7)))
            runner = SimpleNamespace(session_store=SimpleNamespace(_generate_session_key=lambda s:'room', lookup_by_session_key=lambda k: SimpleNamespace(session_id=current[0])))
            authority = SessionAuthority(runner, profile_id='p', instance_id='i', epoch=1, persistence=persistence); runner.session_authority = authority
            authority.sessions['s2'] = LiveSession(source=None, route='room')
            agent = Agent(); authority.adopt_agent('s2', 7, agent)
            a._message_handler = SimpleNamespace(__self__=runner)
            release = asyncio.Event(); original = asyncio.create_task(release.wait()); ready = asyncio.Event(); ready.set()
            a.turns = {'001': {'ready':ready, 'task':original}}; a.given['001'] = ('room', source); a.active_message['room'] = '001'
            try:
                await a._retract([{'id':'001', 'roomId':'room'}]); await asyncio.sleep(.08)
                current[0] = 's2'; await asyncio.sleep(.12)
                self.assertFalse(agent.stop.is_set())
            finally:
                release.set(); await original; await a._cancel_ingress()
