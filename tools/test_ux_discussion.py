"""Discussion UX regressions. All model calls and persistence are isolated/mocked."""
import copy
import io
import json
import sys
import threading
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import discussion
import server


class Handler:
    def __init__(self):
        self.wfile = io.BytesIO()
        self.connection = type('Connection', (), {'settimeout': lambda *a: None})()

    def local_study(self):
        return True

    def send_json(self, data, status=200):
        assert not discussion.workspaces.LOCK._is_owned()
        return data, status

    def send_response(self, *args):
        pass

    def send_header(self, *args):
        pass

    def end_headers(self):
        pass


class DiscussionUXTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.book = {}
        self.stack.enter_context(patch.object(discussion.store, 'load', side_effect=lambda sha: copy.deepcopy(self.book)))
        self.stack.enter_context(patch.object(discussion.store, 'merge', side_effect=self.merge))
        self.stack.enter_context(patch.object(discussion.store, 'store_path', return_value='mock-document'))
        self.stack.enter_context(patch.object(server, 'paper_sha', return_value=('sha', 'unused', 'paper.pdf')))
        self.stack.enter_context(patch.object(server, 'reader_parse', return_value={'paras': []}))
        self.preferences = self.stack.enter_context(patch.object(discussion.llm, 'discussion_preferences',
                                                                 return_value={'retitle_interval': 0}, create=True))
        self.stack.enter_context(patch.object(discussion.llm, 'config', return_value={'provider': 'agy'}))
        self.chat = self.stack.enter_context(patch.object(discussion.llm, 'chat', return_value=('Concise title', {})))
        self.stack.enter_context(patch.dict(discussion.ACTIVE, {}, clear=True))

    def merge(self, sha, delta, **kwargs):
        if 'discussion_sessions' in delta:
            self.book['discussion_sessions'] = copy.deepcopy(delta['discussion_sessions'])
        if 'ask' in delta:
            self.book.setdefault('asks', []).append(copy.deepcopy(delta['ask']))
        return copy.deepcopy(self.book)

    def record(self, n=1):
        return {'id': 'q' + str(n), 'q': 'question', 'a': 'answer', 'used': [], 'sources': []}

    def session(self, count=1):
        value = {'id': 's', 'instance_id': 'instance', 'title': 'provisional', 'title_origin': 'auto',
                 'title_version': 0, 'title_manual': False, 'messages': [self.record(n) for n in range(count)]}
        self.book['discussion_sessions'] = {'s': value}
        return copy.deepcopy(value)

    def test_public_view_filters_deleted_modern_and_legacy_and_reviews_without_mutation(self):
        first, second, third, visible = [self.record(n) for n in range(4)]
        second['discussion_id'] = 'deleted'
        self.book = {'asks': [first, second, third, visible],
                     'discussion_sessions': {'deleted': {'id': 'deleted', 'deleted': True, 'messages': [first]},
                                             'legacy-q2': {'id': 'legacy-q2', 'deleted': True, 'messages': []}},
                     'ask_reviews': {'hidden': {'ask_id': 'q0'}, 'shown': {'ask_id': 'q3'}}}
        original = copy.deepcopy(self.book)
        view = discussion.public_book(self.book)
        self.assertEqual([r['id'] for r in view['asks']], ['q3'])
        self.assertEqual(list(view['discussion_sessions']), ['legacy-q3'])
        self.assertEqual(list(view['ask_reviews']), ['shown'])
        view['discussion_sessions']['legacy-q3']['messages'][0]['a'] = 'changed'
        self.assertEqual(self.book, original)
        self.assertIn('deleted', discussion.sessions(self.book, include_deleted=True))

    def test_deleted_session_survives_unrelated_legacy_rename_and_send_rejected(self):
        self.book = {'asks': [self.record()], 'discussion_sessions': {'gone': {'id': 'gone', 'deleted': True, 'messages': []}}}
        self.assertEqual(discussion.handle(Handler(), {'action': 'rename', 'session_id': 'legacy-q1', 'title': 'mine'})[1], 200)
        self.assertTrue(self.book['discussion_sessions']['gone']['deleted'])
        self.assertEqual(discussion.handle(Handler(), {'action': 'send', 'session_id': 'gone', 'question': 'hi'})[1], 404)
        self.assertEqual([s['id'] for s in discussion.handle(Handler(), {'action': 'list'})[0]['sessions']], ['legacy-q1'])

    def generate(self, question='Explain attention', idx=None, prior=None, images=None, retrieval=None):
        parsed = {'paras': [{'page': i + 1, 'text': 'x' * (2501 if i == 19 else 20)} for i in range(20)]}
        with patch.object(discussion.llm, 'retrieve', return_value=retrieval or [16, 17, 18, 19]), \
             patch('subscription.run', return_value='Explanation [#19] [#999]') as run:
            result = discussion.answer(parsed, question, idx, prior or [], lambda **e: None, threading.Event(), images)
        return result, run.call_args.args[1]

    def test_fresh_sources_precede_history_and_truncation_is_explicit(self):
        result, messages = self.generate(idx=15, prior=[dict(self.record(), used=list(range(12)))])
        self.assertEqual(result['used'], [15, 16, 17, 18, 19, 0, 1, 2])
        source = next(s for s in result['sources'] if s['idx'] == 19)
        self.assertTrue(source['truncated'])
        self.assertEqual(source['original_length'], 2501)
        self.assertEqual(len(source['text']), 2500)
        self.assertFalse(result['sources'][0]['truncated'])
        self.assertEqual(json.loads(messages[-1]['content'])['sources'], result['sources'])
        self.assertEqual(result['cited'], [19])
        self.assertEqual(result['unverified_citations'], [999])
        self.assertEqual(result['auto_review'], 'manual')

    def test_plain_text_never_reuses_historical_images(self):
        prior = [dict(self.record(), images=[{'url': 'data:old', 'label': 'old picture'}])]
        with patch.object(discussion.llm, 'vision_config') as vision:
            result, messages = self.generate(prior=prior)
        vision.assert_not_called()
        self.assertFalse(result['uses_image'])
        self.assertEqual(result['images'], [])
        self.assertIsInstance(messages[-1]['content'], str)
        self.assertNotIn('data:old', json.dumps(messages))

    def test_only_current_images_use_vision(self):
        images = [{'url': 'data:current', 'label': 'current'}]
        with patch.object(discussion.llm, 'vision_config', return_value={'provider': 'agy'}) as vision:
            result, messages = self.generate(images=images)
        vision.assert_called_once()
        self.assertTrue(result['uses_image'])
        self.assertEqual(messages[-1]['content'][1]['image_url']['url'], 'data:current')

    def test_natural_prompt_keeps_paper_evidence_and_search_constraints(self):
        _, messages = self.generate()
        system = messages[0]['content']
        self.assertNotEqual(system, discussion.llm.ASK_SYSTEM)
        for phrase in ('概念和背景解释', '只依据本轮提供的原文或图片', '材料不足', '没有联网搜索工具', '[#段落编号]'):
            self.assertIn(phrase, system)
        self.assertNotIn('180 字以内', system)

    def test_api_truncated_generation_is_rejected(self):
        response = unittest.mock.MagicMock()
        response.__enter__.return_value = iter([
            b'data: {"choices":[{"delta":{"content":"partial"}}]}\n',
            b'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n',
        ])
        cfg = {'provider': 'api', 'model': 'mock', 'base': 'https://unused.invalid', 'key': 'mock'}
        with patch.object(discussion.llm, 'config', return_value=cfg), \
             patch.object(discussion.llm, 'retrieve', return_value=[]), \
             patch.object(discussion.llm, '_open', return_value=response):
            with self.assertRaisesRegex(RuntimeError, '未完整'):
                discussion.answer({'paras': []}, 'question', None, [], lambda **e: None, threading.Event())

    def test_empty_paper_has_no_fabricated_sources(self):
        with patch.object(discussion.llm, 'retrieve', return_value=[]), \
             patch('subscription.run', return_value='General explanation [#0]'):
            record = discussion.answer({'paras': []}, 'Explain a concept', None, [], lambda **e: None, threading.Event())
        self.assertEqual(record['sources'], [])
        self.assertEqual(record['used'], [])
        self.assertEqual(record['cited'], [])
        self.assertEqual(record['unverified_citations'], [0])

    def test_first_title_and_configured_interval_only(self):
        for count, interval, expected in [(1, 0, True), (2, 0, False), (4, 0, False), (4, 4, True), (5, 4, False), (8, 4, True)]:
            with self.subTest(count=count, interval=interval):
                snapshot = self.session(count)
                self.preferences.return_value = {'retitle_interval': interval}
                worker = discussion.schedule_title('sha', 'paper.pdf', 's', snapshot)
                self.assertEqual(worker is not None, expected)
                if worker:
                    worker.join(2)
                    self.assertFalse(worker.is_alive())
                    self.assertEqual(self.book['discussion_sessions']['s']['title'], 'Concise title')

    def test_title_stale_guards_for_rename_delete_new_turn_and_identity(self):
        for change in ('rename', 'delete', 'turn', 'identity', 'version', 'missing'):
            with self.subTest(change=change):
                snapshot = self.session()
                def title(*args, **kwargs):
                    self.assertFalse(discussion.workspaces.LOCK._is_owned())
                    latest = self.book['discussion_sessions']['s']
                    if change == 'rename':
                        latest.update(title='mine', title_manual=True, title_version=1)
                    elif change == 'delete':
                        latest['deleted'] = True
                    elif change == 'turn':
                        latest['messages'].append(self.record(2))
                    elif change == 'identity':
                        latest['instance_id'] = 'replacement'
                    elif change == 'version':
                        latest['title_version'] += 1
                    else:
                        self.book['discussion_sessions'].clear()
                    return 'STALE', {}
                self.chat.side_effect = title
                discussion._update_title('sha', 'paper.pdf', 's', snapshot, {})
                self.assertNotIn('STALE', json.dumps(self.book))

    def test_manual_and_legacy_titles_are_preserved(self):
        snapshot = self.session()
        snapshot['title_manual'] = True
        self.assertIsNone(discussion.schedule_title('sha', 'paper.pdf', 's', snapshot))
        snapshot.pop('title_manual')
        snapshot.pop('title_origin')
        self.assertIsNone(discussion.schedule_title('sha', 'paper.pdf', 's', snapshot))
        self.chat.assert_not_called()

    def test_title_failure_does_not_change_saved_answer(self):
        snapshot = self.session()
        original = copy.deepcopy(self.book)
        self.chat.side_effect = RuntimeError('provider offline')
        discussion._update_title('sha', 'paper.pdf', 's', snapshot, {})
        self.assertEqual(self.book, original)

    def test_slow_title_does_not_block_stream_or_lose_workspace_context(self):
        entered, release = threading.Event(), threading.Event()
        workers = []
        original_schedule = discussion.schedule_title
        expected_context = object()
        token = discussion.workspaces.ACTIVE.set(expected_context)
        self.addCleanup(discussion.workspaces.ACTIVE.reset, token)
        def title(*args, **kwargs):
            self.assertIs(discussion.workspaces.ACTIVE.get(), expected_context)
            self.assertIsNone(discussion.llm._TASK_CANCEL.get())
            self.assertIsNone(discussion.llm._DEADLINE.get())
            entered.set()
            release.wait(3)
            return 'async', {}
        handler = Handler()
        def schedule(*args):
            events = [json.loads(line) for line in handler.wfile.getvalue().splitlines()]
            self.assertIn('record', events[-1])
            self.assertEqual(self.book['asks'][0]['id'], 'q1')
            workers.append(original_schedule(*args))
        self.chat.side_effect = title
        try:
            with patch.object(discussion, 'answer', return_value=self.record()), patch.object(discussion, 'schedule_title', side_effect=schedule):
                discussion.handle(handler, {'action': 'send', 'question': 'hello'})
            self.assertTrue(entered.wait(1))
            self.assertTrue(workers[0].is_alive())
            self.assertFalse(discussion.ACTIVE)
        finally:
            release.set()
            for worker in workers:
                if worker:
                    worker.join(2)
        self.assertEqual(next(iter(self.book['discussion_sessions'].values()))['title'], 'async')

    def test_delete_during_answer_discards_late_response(self):
        snapshot = self.session(0)
        def answer(*args, **kwargs):
            self.assertEqual(discussion.handle(Handler(), {'action': 'delete', 'session_id': 's'})[1], 200)
            return self.record()
        with patch.object(discussion, 'answer', side_effect=answer):
            handler = Handler()
            discussion.handle(handler, {'action': 'send', 'session_id': 's', 'question': 'hello'})
        self.assertEqual(self.book.get('asks', []), [])
        self.assertTrue(self.book['discussion_sessions']['s']['deleted'])
        self.assertNotIn('record', json.loads(handler.wfile.getvalue().splitlines()[-1]))

    def test_rename_during_answer_preserved_in_saved_record(self):
        self.session(0)
        def answer(*args, **kwargs):
            self.assertEqual(discussion.handle(Handler(), {'action': 'rename', 'session_id': 's', 'title': 'mine'})[1], 200)
            return self.record()
        with patch.object(discussion, 'answer', side_effect=answer):
            discussion.handle(Handler(), {'action': 'send', 'session_id': 's', 'question': 'hello'})
        self.assertEqual(self.book['asks'][0]['discussion_title'], 'mine')
        self.assertTrue(self.book['discussion_sessions']['s']['title_manual'])
        self.chat.assert_not_called()


if __name__ == '__main__':
    unittest.main()
