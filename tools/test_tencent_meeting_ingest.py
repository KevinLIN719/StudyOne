"""Tencent import uses temporary directories and simulated browser/network only."""
import base64
import io
import json
from pathlib import Path
import tempfile
import threading
import time
import os
import subprocess
import http.client
import unittest
import zlib
from contextlib import contextmanager
from unittest.mock import Mock, patch

import server
import course_ingest
import course_tracks
import llm
import tencent_meeting_ingest as tm
from workspace_store import WorkspaceContext
from tools.test_studyone_phase2a import mp4
from tools.test_studyone_phase2a import generate


SHARE = 'https://meeting.tencent.com/cw/visible-recording'
MEDIA = 'https://example.vod2.myqcloud.com/lecture.mp4?token=do-not-log'
SRT = '1\n00:00:01,250 --> 00:00:03,500\nHello class.\n\n2\n00:00:08,000 --> 00:00:09,000\nNext point.\n'


def make_play_url(path='/rec/lecture_screen.mp4', target_host='bucket-123.file.myqcloud.com',
                  source_host='ylz.cos.meeting.tencent.com', target_path=None, action='Play',
                  target_suffix=''):
    claims = {
        'TLS.action': f'{action}|https://{target_host}{target_path or path}{target_suffix}|extra',
        'TLS.expire_after': 1893456000,
    }
    token = base64.urlsafe_b64encode(zlib.compress(json.dumps(claims).encode())).decode().rstrip('=')
    return f'https://{source_host}{path}?token={token}&sign=keep'


class TencentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.project, self.destination = self.root / 'project', self.root / 'courses'
        self.project.mkdir()
        self.destination.mkdir()
        self.settings = patch.object(llm, '_SETTINGS', {'authorized_course_roots': [str(self.destination)]})
        self.settings.start()
        self.addCleanup(self.settings.stop)
        self.browser = tm.BrowserSession()
        self.browser.inventory = {'one': {'id': 'one', 'title': 'Lecture 01', 'share_url': SHARE}}
        self.session = patch.object(tm, 'session', return_value=self.browser)
        self.session.start()
        self.addCleanup(self.session.stop)

    def track(self):
        context = WorkspaceContext('code', self.project)
        course_tracks.CourseTrack.create(context, {'track_id': 'course-test', 'title': 'Tests'})
        return course_tracks.CourseTrack(context, 'course-test')

    def test_urls_reject_credentials_ports_encoded_hosts_and_suffix_spoofing(self):
        self.assertEqual(tm.safe_url(SHARE), SHARE)
        self.assertEqual(tm.safe_url(MEDIA, True), MEDIA)
        self.assertTrue(tm.safe_url('https://bucket-123.file.myqcloud.com/a_screen.mp4?token=x', True))
        for url in ('http://meeting.tencent.com/cw/a', 'https://meeting.tencent.com.evil.org/a',
                    'https://meeting.tencent.com@127.0.0.1/a', 'https://meeting.tencent.com:444/a',
                    'https://127.0.0.1/a', 'https://meeting.tencent.com\\@evil.org/a',
                    'https://%6deeting.tencent.com/a', 'file:///C:/secret',
                    'https://evil.myqcloud.com/a'):
            with self.subTest(url=url), self.assertRaises(course_tracks.CourseError):
                tm.safe_url(url, True)

    def test_pinned_dns_rejects_private_and_mixed_answers_before_connect(self):
        for ips in (['127.0.0.1'], ['169.254.169.254'], ['8.8.8.8', '10.0.0.1'], ['::1']):
            with patch.object(tm.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', (ip, 443)) for ip in ips]), \
                    patch.object(tm.socket, 'create_connection') as connect:
                with self.assertRaises(course_tracks.CourseError):
                    tm.PinnedHTTPS('example.vod2.myqcloud.com').connect()
                connect.assert_not_called()

    def test_redirect_is_checked_before_next_connection(self):
        connection = Mock()
        connection.getresponse.return_value.status = 302
        connection.getresponse.return_value.getheader.return_value = 'https://127.0.0.1/secret'
        with patch.object(tm, 'PinnedHTTPS', return_value=connection) as factory:
            with self.assertRaises(course_tracks.CourseError):
                with tm.download_response(MEDIA):
                    self.fail('redirect must be rejected')
        self.assertEqual(factory.call_count, 1)
        connection.close.assert_called()

    def test_pinned_connection_uses_validated_sockaddr_without_second_resolution(self):
        raw = Mock()
        context = Mock()
        with patch.object(tm.socket, 'getaddrinfo', return_value=[(2, 1, 6, '', ('8.8.8.8', 443))]) as dns, \
                patch.object(tm.socket, 'socket', return_value=raw), \
                patch.object(tm.socket, 'create_connection') as resolve_again:
            tm.PinnedHTTPS('example.vod2.myqcloud.com', context=context).connect()
        self.assertEqual(dns.call_count, 1)
        resolve_again.assert_not_called()
        raw.connect.assert_called_once_with(('8.8.8.8', 443))
        context.wrap_socket.assert_called_once_with(raw, server_hostname='example.vod2.myqcloud.com')

    def test_names_and_authorized_paths(self):
        self.assertEqual(tm.safe_filename('../Lecture:01?.mp4'), '_Lecture_01_.mp4')
        self.assertLessEqual(len(tm.safe_filename('课程名称' * 80).encode('utf-8')), 224)
        for name in ('', '..', 'CON', 'NUL.txt', 'COM¹'):
            with self.subTest(name=name), self.assertRaises(course_tracks.CourseError):
                tm.safe_filename(name)
        self.assertEqual(tm.authorized_directory(self.project, str(self.destination)), self.destination)
        for directory in (self.root, self.project, self.destination / '..' / 'project'):
            with self.assertRaises(course_tracks.CourseError):
                tm.authorized_directory(self.project, str(directory))
        linked = self.destination / 'linked'
        try:
            linked.symlink_to(self.root, target_is_directory=True)
        except OSError:
            return
        with self.assertRaises(course_tracks.CourseError):
            tm.authorized_directory(self.project, str(linked))

    def test_transcript_preserves_fractional_ends_and_gaps(self):
        data = course_ingest.transcript(tm.transcript_text(SRT))['segments']
        self.assertEqual([(r['start_s'], r['end_s']) for r in data], [(1.25, 3.5), (8, 9)])
        self.assertEqual(data[0]['text'], 'Hello class.')
        for bad in ('summary without times', '00:00:03,000 --> 00:00:02,000\nbad',
                    '00:61:03,000 --> 00:62:03,000\nbad'):
            with self.assertRaises(course_tracks.CourseError):
                tm.transcript_text(bad)
        self.assertIn('start_s=1.25', tm.transcript_text('WEBVTT\n\n00:01.250 --> 00:03.500\nHello\n'))

    def test_scan_uses_current_visible_page_and_keeps_urls_out_of_results(self):
        client = Mock()
        client.call.return_value = {'result': {'value': {'url': SHARE, 'title': 'Class', 'links': [
            {'url': SHARE + '2', 'title': 'Second'}, {'url': 'https://evil.org/cw/a', 'title': 'Fake'},
            {'url': SHARE + '2', 'title': 'Duplicate'}]}}}
        @contextmanager
        def page():
            yield client
        with patch.object(self.browser, 'page', page):
            result = self.browser.scan(SHARE)
        self.assertEqual(len(result['items']), 1)
        self.assertEqual(result['items'][0]['title'], 'Second')
        self.assertEqual(result['items'][0]['video_url'], '')
        self.assertNotIn('token=', json.dumps(result))

    def test_resolve_recording_url_decodes_play_token_and_rejects_tampering(self):
        screen_url = make_play_url('/rec/week01_screen.mp4')
        resolved, info = tm.resolve_recording_url(screen_url)
        self.assertTrue(resolved.startswith('https://bucket-123.file.myqcloud.com/rec/week01_screen.mp4?token='))
        self.assertIn('&sign=keep', resolved)
        self.assertEqual(info['host'], 'bucket-123.file.myqcloud.com')
        self.assertEqual(info['filename'], 'week01_screen.mp4')
        self.assertEqual(info['view'], 'screen')
        self.assertEqual(info['expires_claim'], 1893456000)

        speaker_url = make_play_url('/rec/week01_speaker.mp4')
        _, speaker_info = tm.resolve_recording_url(speaker_url)
        self.assertEqual(speaker_info['view'], 'speaker')

        bad_cases = [
            make_play_url('/rec/a_screen.mp4', target_host='evil.example.com'),
            make_play_url('/rec/a_screen.mp4', target_path='/rec/other.mp4'),
            make_play_url('/rec/a_screen.mp4', action='Download'),
            make_play_url('/rec/a_screen.mp4', target_suffix='?injected=1'),
            make_play_url('/rec/a_screen.mp4', target_suffix='#frag'),
            'https://ylz.cos.meeting.tencent.com/rec/a_screen.mp4',
            'https://ylz.cos.meeting.tencent.com/rec/page.html?token=abc',
            'https://ylz.cos.meeting.tencent.com/rec/a_screen.mp4?token=not-zlib',
        ]
        for bad in bad_cases:
            with self.subTest(bad=bad[:60]), self.assertRaises(course_tracks.CourseError):
                tm.resolve_recording_url(bad)

        # Zip-bomb / excessive decompressed claim size must be rejected.
        huge = base64.urlsafe_b64encode(zlib.compress(b'{' + b' ' * 70000 + b'}')).decode().rstrip('=')
        with self.assertRaises(course_tracks.CourseError):
            tm.resolve_recording_url(f'https://ylz.cos.meeting.tencent.com/rec/a_screen.mp4?token={huge}')

    def test_download_response_resolves_token_and_sends_meeting_referer(self):
        screen_url = make_play_url('/rec/week02_screen.mp4')
        connection = Mock()
        connection.getresponse.return_value.status = 200
        with patch.object(tm, 'PinnedHTTPS', return_value=connection) as factory:
            with tm.download_response(screen_url):
                pass
        factory.assert_called_once()
        self.assertEqual(factory.call_args.args[0], 'bucket-123.file.myqcloud.com')
        headers = connection.request.call_args.kwargs['headers']
        self.assertEqual(headers['Referer'], 'https://meeting.tencent.com/')

    def test_export_source_prefers_screen_over_speaker_and_allows_play_token_without_export_button(self):
        speaker_url = make_play_url('/rec/class_speaker.mp4')
        screen_url = make_play_url('/rec/class_screen.mp4')
        @contextmanager
        def page():
            yield Mock()
        with patch.object(self.browser, 'page', page), patch.object(self.browser, 'snapshot', return_value={
                'url': SHARE, 'allowed': False, 'video': speaker_url, 'videos': [speaker_url, screen_url]}):
            media, subtitle = self.browser.export_source('one')
        self.assertIsNone(subtitle)
        self.assertTrue(media.startswith('https://bucket-123.file.myqcloud.com/rec/class_screen.mp4?token='))

    def test_direct_media_url_downloads_and_submits_to_course_pipeline(self):
        screen_url = make_play_url('/rec/cs_lecture_screen.mp4')
        track = self.track()
        manager = Mock()
        manager.submit.return_value = {'lec_id': 'lec-direct', 'status': 'queued'}
        with patch.object(tm, 'download_response', side_effect=lambda url: self.response(mp4())):
            result = tm.import_items(track, {
                'save_dir': str(self.destination),
                'direct_media_url': screen_url,
                'title': 'Lecture 03',
                'filename': 'Lecture 03.mp4',
                'enable_pass_b': True,
            }, manager, {'text': {}, 'vision': {}})
        row = result['results'][0]
        self.assertEqual(row['lec_id'], 'lec-direct')
        self.assertEqual(row['video_view'], 'screen')
        self.assertNotIn('warning', row)
        self.assertNotIn('token=', json.dumps(result))
        self.assertTrue((self.destination / 'Lecture 03.mp4').exists())
        inputs = manager.submit.call_args.args[1]
        self.assertEqual(inputs['mode'], 'video_slides')
        self.assertEqual(inputs['title'], 'Lecture 03')
        self.assertEqual(track.asset(inputs['video_asset_id'])['kind'], 'video')

    def test_speaker_only_direct_media_url_attaches_warning(self):
        speaker_url = make_play_url('/rec/cs_lecture_speaker.mp4')
        track = self.track()
        manager = Mock()
        manager.submit.return_value = {'lec_id': 'lec-spk', 'status': 'queued'}
        with patch.object(tm, 'download_response', side_effect=lambda url: self.response(mp4())):
            result = tm.import_items(track, {
                'save_dir': str(self.destination),
                'direct_media_url': speaker_url,
            }, manager, {'text': {}})
        row = result['results'][0]
        self.assertEqual(row['lec_id'], 'lec-spk')
        self.assertEqual(row['video_view'], 'speaker')
        self.assertIn('_speaker.mp4', row.get('warning', ''))

    def test_disabled_export_cannot_use_player_source(self):
        client = Mock()
        @contextmanager
        def page():
            yield client
        with patch.object(self.browser, 'page', page), patch.object(self.browser, 'snapshot', return_value={
                'url': SHARE, 'allowed': False, 'video': MEDIA}):
            with self.assertRaises(course_tracks.CourseError) as error:
                self.browser.export_source('one')
        self.assertEqual(error.exception.code, 'tencent_download_not_allowed')

    def test_blob_only_player_reports_manual_export_instead_of_guessing(self):
        @contextmanager
        def page():
            yield Mock()
        with patch.object(self.browser, 'page', page), patch.object(self.browser, 'snapshot', return_value={
                'url': SHARE, 'allowed': True, 'video': 'blob:https://meeting.tencent.com/uuid'}):
            with self.assertRaises(course_tracks.CourseError) as error:
                self.browser.export_source('one')
        self.assertEqual(error.exception.code, 'tencent_export_required')

    @contextmanager
    def response(self, content, length=None):
        response = io.BytesIO(content)
        response.getheader = lambda key: str(len(content)) if length is None else length
        yield response

    def test_streaming_download_limits_and_no_partial_or_overwrite(self):
        with self.assertRaises(course_tracks.CourseError):
            tm.write_download(self.project, self.destination, '../outside.mp4', MEDIA)
        with patch.object(tm, 'download_response', side_effect=lambda url: self.response(mp4())):
            video = tm.write_download(self.project, self.destination, 'Lecture.mp4', MEDIA)
            self.assertEqual(video.read_bytes(), mp4())
            with self.assertRaises(course_tracks.CourseError):
                tm.write_download(self.project, self.destination, 'Lecture.mp4', MEDIA)
        self.assertFalse(list(self.destination.glob('*.part')))
        with patch.object(tm, 'download_response', side_effect=lambda url: self.response(b'<html>login</html>')):
            with self.assertRaises(course_tracks.CourseError):
                tm.write_download(self.project, self.destination, 'bad.mp4', MEDIA)
        self.assertFalse((self.destination / 'bad.mp4').exists())
        with patch.object(tm, 'download_response', side_effect=lambda url: self.response(b'1234', '5')):
            with self.assertRaises(course_tracks.CourseError):
                tm.download(MEDIA, io.BytesIO(), 8)
        with patch.object(tm, 'download_response', side_effect=lambda url: self.response(b'123456789')):
            with self.assertRaises(course_tracks.CourseError):
                tm.download(MEDIA, io.BytesIO(), 8)

    def test_gpu_and_cloud_paths_register_actual_assets(self):
        for cloud in (False, True):
            with self.subTest(cloud=cloud):
                track = self.track() if not cloud else course_tracks.CourseTrack(WorkspaceContext('code', self.project), 'course-test')
                manager = Mock()
                manager.submit.return_value = {'lec_id': 'lec-1', 'status': 'queued'}
                def response(url):
                    return self.response(SRT.encode() if url.endswith('.srt') else mp4())
                with patch.object(self.browser, 'export_source', return_value=(MEDIA, MEDIA + '.srt' if cloud else None)), \
                        patch.object(tm, 'download_response', side_effect=response):
                    result = tm.import_items(track, {'save_dir': str(self.destination),
                        'transcript_mode': 'prefer_cloud_transcript' if cloud else 'auto_gpu',
                        'items': [{'id': 'one', 'filename': f'Lecture-{cloud}.mp4'}]}, manager, {'text': {}})
                self.assertEqual(result['results'][0]['lec_id'], 'lec-1')
                inputs = manager.submit.call_args.args[1]
                self.assertEqual(inputs['mode'], 'transcript_slides' if cloud else 'video_slides')
                self.assertEqual(track.asset(inputs['video_asset_id'])['kind'], 'video')
                if cloud:
                    with track.resolve_track_asset(inputs['transcript_asset_id']) as (_, file):
                        self.assertEqual(len(course_ingest.transcript(file.read().decode())['segments']), 2)

    def test_unknown_item_and_forged_url_do_not_download(self):
        track = self.track()
        with patch.object(tm, 'write_download') as download:
            for item in ({'id': 'other', 'video_url': MEDIA}, {'id': 'one', 'share_url': SHARE + 'wrong'}):
                with self.assertRaises(course_tracks.CourseError):
                    tm.import_items(track, {'save_dir': str(self.destination), 'items': [item]}, Mock(), {})
            download.assert_not_called()

    def test_actual_ingest_queue_reaches_draft_using_cloud_timestamps(self):
        track = self.track()
        manager = course_ingest.CourseIngestManager(track.context)
        with patch.object(self.browser, 'export_source', return_value=(MEDIA, MEDIA + '.srt')), \
                patch.object(tm, 'download_response', side_effect=lambda url: self.response(SRT.encode() if url.endswith('.srt') else mp4())), \
                patch.object(llm, 'chat', side_effect=generate):
            result = tm.import_items(track, {'save_dir': str(self.destination), 'enable_pass_b': False,
                'transcript_mode': 'prefer_cloud_transcript', 'items': [{'id': 'one', 'filename': 'Class.mp4'}]},
                manager, {'revision': 'fixture', 'text': {'provider': 'cli'}, 'vision': {}})
            self.assertFalse(result['results'][0].get('error'))
            with manager.changed:
                self.assertTrue(manager.changed.wait_for(lambda: not manager.jobs, timeout=10))
        lecture = manager.status(track, result['results'][0]['lec_id'])
        self.assertEqual(lecture['status'], 'draft_ready')

    def test_root_revocation_mid_download_removes_partial(self):
        def download(url, file, limit, guard):
            file.write(mp4())
            with patch.object(llm, '_SETTINGS', {}):
                guard()
        with patch.object(tm, 'download', side_effect=download):
            with self.assertRaises(course_tracks.CourseError):
                tm.write_download(self.project, self.destination, 'Class.mp4', MEDIA)
        self.assertEqual(list(self.destination.iterdir()), [])

    @unittest.skipIf(os.name == 'nt', 'POSIX dirfd race; Windows holds no-delete-sharing directory handles')
    def test_directory_swap_cannot_publish_or_cleanup_in_foreign_directory(self):
        moved, outside = self.root / 'moved', self.root / 'outside'
        outside.mkdir()
        protected = outside / 'keep.txt'
        protected.write_text('keep')
        def download(url, file, limit, guard):
            file.write(mp4())
            self.destination.rename(moved)
            self.destination.symlink_to(outside, target_is_directory=True)
        with patch.object(tm, 'download', side_effect=download):
            with self.assertRaises(course_tracks.CourseError):
                tm.write_download(self.project, self.destination, 'Class.mp4', MEDIA)
        self.assertEqual([p.name for p in outside.iterdir()], ['keep.txt'])
        self.assertEqual(protected.read_text(), 'keep')
        self.assertEqual(list(moved.iterdir()), [])

    def test_cloud_failure_falls_back_and_keeps_successful_video(self):
        track, manager = self.track(), Mock()
        manager.submit.return_value = {'lec_id': 'queued', 'status': 'queued'}
        with patch.object(self.browser, 'export_source', return_value=(MEDIA, MEDIA + '.srt')), \
                patch.object(tm, 'download_response', side_effect=lambda url: self.response(b'no timestamps' if url.endswith('.srt') else mp4())):
            result = tm.import_items(track, {'save_dir': str(self.destination),
                'transcript_mode': 'prefer_cloud_transcript', 'items': [{'id': 'one', 'filename': 'Class.mp4'}]}, manager, {})
        self.assertIn('warning', result['results'][0])
        self.assertEqual(manager.submit.call_args.args[1]['mode'], 'video_slides')
        self.assertTrue((self.destination / 'Class.mp4').exists())
        self.assertFalse((self.destination / 'Class.txt').exists())

    def test_status_and_changed_share_do_not_reuse_old_inventory(self):
        info = tm.status(self.project)
        self.assertEqual(info['default_save_dir'], str(self.destination))
        self.browser.requested_url = SHARE
        with self.assertRaises(course_tracks.CourseError):
            self.browser.scan(SHARE + '-different')

    @unittest.skipUnless(os.environ.get('STUDYONE_TEST_TENCENT_BROWSER') == '1', 'opt-in isolated CDP browser smoke')
    def test_real_cdp_handshake_and_command_without_login(self):
        executable = tm.browser_executable()
        if not executable:
            self.skipTest('Edge/Chrome not installed')
        browser = tm.BrowserSession()
        self.addCleanup(browser.close)
        browser.profile = tempfile.mkdtemp(prefix='studyone-cdp-smoke-')
        browser.process = subprocess.Popen([executable, '--headless=new', '--no-first-run', '--disable-gpu',
            '--remote-debugging-port=0', f'--user-data-dir={browser.profile}', 'about:blank'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        active = Path(browser.profile) / 'DevToolsActivePort'
        for _ in range(100):
            if active.exists():
                browser.port = int(active.read_text().splitlines()[0])
                break
            time.sleep(.1)
        self.assertIsNotNone(browser.port)
        target = next(t for t in browser.targets() if t.get('type') == 'page')
        cdp = tm.CDP(target['webSocketDebuggerUrl'], browser.port)
        self.addCleanup(cdp.close)
        response = cdp.call('Runtime.evaluate', {'expression': '({answer:42})', 'returnByValue': True})
        self.assertEqual(response['result']['value'], {'answer': 42})

    def test_routes_are_local_only(self):
        class Remote:
            command = 'GET'
            def local_study(self):
                return False
            def send_json(self, body, status=200):
                return body, status
        context = WorkspaceContext('code', self.project)
        with patch.object(tm, 'status') as status:
            self.assertEqual(server.Handler.code_get(Remote(), context, ['tencent-meeting', 'status'], {})[1], 403)
            self.assertEqual(server.Handler.course_route(Remote(), context, ['course-test', 'tencent-meeting', 'import'], {}, method='POST', payload={})[1], 403)
            status.assert_not_called()

    def test_http_routes_reach_global_session_and_track_import(self):
        context = WorkspaceContext('code', self.project)
        course_tracks.CourseTrack.create(context, {'track_id': 'http-test', 'title': 'HTTP fixture'})
        with patch.object(server, 'ROOT', str(self.project)), \
                patch.object(tm, 'status', return_value={'session_active': False}) as status, \
                patch.object(tm, 'browser_action', return_value={'ok': True}) as action, \
                patch.object(tm, 'import_items', return_value={'ok': True, 'results': []}) as importer, \
                patch.object(server, 'course_ingest_manager', return_value=Mock()):
            listener = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
            thread = threading.Thread(target=listener.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
            thread.start()
            try:
                connection = http.client.HTTPConnection('127.0.0.1', listener.server_port, timeout=5)
                connection.request('GET', '/api/workspaces/code/tencent-meeting/status')
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                response.read()
                status.assert_called_once_with(self.project)
                for verb in ('open', 'scan', 'close'):
                    connection.request('POST', '/api/workspaces/code/tencent-meeting/' + verb,
                                       json.dumps({'share_url': SHARE}), {'Content-Type': 'application/json'})
                    response = connection.getresponse()
                    self.assertEqual(response.status, 200)
                    response.read()
                    self.assertEqual(action.call_args.args[1], verb)
                connection.request('POST', '/api/workspaces/code/tracks/http-test/tencent-meeting/import',
                                   json.dumps({'items': []}), {'Content-Type': 'application/json'})
                response = connection.getresponse()
                self.assertEqual(response.status, 202)
                response.read()
                self.assertEqual(importer.call_args.args[0].track_id, 'http-test')
                connection.request('POST', '/api/workspaces/code/tencent-meeting/open', '{}',
                                   {'Content-Type': 'application/json', 'Origin': 'https://foreign.invalid'})
                response = connection.getresponse()
                self.assertEqual(response.status, 403)
                response.read()
                connection.close()
            finally:
                listener.shutdown()
                thread.join(timeout=5)
                listener.server_close()


if __name__ == '__main__':
    unittest.main()
