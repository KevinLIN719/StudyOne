"""SSE delivery persists only a verified result and detaches broken clients."""
import io
import json
import unittest
from unittest.mock import patch

import server


class FakeHandler:
    def __init__(self, output=None):
        self.wfile = output if output is not None else io.BytesIO()
        self.headers_sent = {}

    def send_response(self, code):
        self.code = code

    def send_header(self, key, value):
        self.headers_sent[key] = value

    def end_headers(self):
        pass


class ExplainStreamRoute(unittest.TestCase):
    def result(self, output):
        return [json.loads(line[6:]) for line in output.getvalue().decode().splitlines()
                if line.startswith('data: ')]

    def test_drafts_never_saved_and_result_saved_before_delivery(self):
        explanation = {'id': 'verified', 'plain': 'supported'}
        events = iter([{'event': 'delta', 'data': {'text': '{"plain":"draft"', 'verified': False}},
                       {'event': 'result', 'data': {'explanation': explanation, 'cached': False}}])
        # iter(list) lacks close; use an actual generator, as the production API does.
        def stream(*args, **kwargs):
            yield from events
        handler = FakeHandler()
        with patch.object(server.paragraph_explain, 'stream', side_effect=stream), \
                patch.object(server.store, 'merge') as save:
            server.Handler.stream_explanation(handler, [], {}, 'sha', 'paper.pdf')
        save.assert_called_once_with('sha', {'paragraph_explanation': explanation}, path='paper.pdf')
        self.assertEqual(self.result(handler.wfile)[-1]['explanation'], explanation)
        self.assertEqual(handler.headers_sent['Content-Type'], 'text/event-stream; charset=utf-8')

    def test_verified_cache_needs_no_model_or_write(self):
        handler = FakeHandler()
        with patch.object(server.paragraph_explain, 'stream') as model, \
                patch.object(server.store, 'merge') as save:
            server.Handler.stream_explanation(handler, [], {}, 'sha', 'paper.pdf', {'id': 'cached'})
        model.assert_not_called()
        save.assert_not_called()
        self.assertTrue(self.result(handler.wfile)[0]['cached'])

    def test_store_failure_is_not_reported_as_success(self):
        def stream(*args, **kwargs):
            yield {'event': 'result', 'data': {'explanation': {'id': 'verified'}, 'cached': False}}
        handler = FakeHandler()
        with patch.object(server.paragraph_explain, 'stream', side_effect=stream), \
                patch.object(server.store, 'merge', side_effect=OSError('secret private path')):
            server.Handler.stream_explanation(handler, [], {}, 'sha', 'paper.pdf')
        events = self.result(handler.wfile)
        self.assertEqual(events[0]['code'], 'explain_unavailable')
        self.assertNotIn('secret', handler.wfile.getvalue().decode())
        self.assertNotIn('event: result', handler.wfile.getvalue().decode())

    def test_disconnect_cancels_and_closes_stream(self):
        class Broken(io.BytesIO):
            def write(self, value):
                raise BrokenPipeError()
        state = {}
        def stream(*args, **kwargs):
            state['cancel'] = kwargs['cancel']
            try:
                yield {'event': 'progress', 'data': {'phase': 'generation'}}
            finally:
                state['closed'] = True
        with patch.object(server.paragraph_explain, 'stream', side_effect=stream), \
                patch.object(server.store, 'merge') as save:
            server.Handler.stream_explanation(FakeHandler(Broken()), [], {}, 'sha', 'paper.pdf')
        self.assertTrue(state['cancel'].is_set())
        self.assertTrue(state['closed'])
        save.assert_not_called()


if __name__ == '__main__':
    unittest.main()
