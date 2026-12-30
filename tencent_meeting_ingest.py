"""Local, user-authenticated Tencent Meeting import. No credential collection.

Only DOM-visible recording links and explicitly enabled export controls are used.
Signed URLs and the scan inventory stay in memory. Blob/HLS-only players and
disabled exports fail explicitly; this is not a private-API or DRM downloader.
"""
import atexit
import base64
from contextlib import contextmanager
import hashlib
import http.client
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, urljoin, urlsplit, urlunsplit
import urllib.request
import zlib

import course_tracks as tracks
import llm

MAX_VIDEO = 8 * 1024**3
_SESSIONS = {}
_LOCK = threading.Lock()


def safe_url(value, media=False):
    if not isinstance(value, str) or len(value) > 16000 or re.search(r'[\x00-\x20\\]', value):
        raise tracks.CourseError('腾讯会议链接无效')
    try:
        u = urlsplit(value)
        host = (u.hostname or '').lower()
        port = u.port
    except ValueError:
        raise tracks.CourseError('腾讯会议链接无效') from None
    allowed = host == 'meeting.tencent.com' or host.endswith('.meeting.tencent.com')
    if media:
        allowed = allowed or host.endswith(('.vod2.myqcloud.com', '.vod.myqcloud.com',
                                            '.vod2.qcloud.com', '.vcloud.qq.com',
                                            '.file.myqcloud.com'))
        allowed = allowed or bool(re.fullmatch(r'[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com', host))
    if u.scheme != 'https' or not allowed or port not in (None, 443) or u.username or u.password:
        raise tracks.CourseError('仅允许腾讯会议或受支持的腾讯云 HTTPS 地址', 403, 'tencent_url_denied')
    return urlunsplit(('https', u.netloc, u.path or '/', u.query, ''))


def media_view(url):
    path = urlsplit(str(url or '')).path.lower()
    if path.endswith('_screen.mp4'):
        return 'screen'
    if path.endswith('_speaker.mp4'):
        return 'speaker'
    return 'other'


def resolve_recording_url(source):
    """Read compressed JSON Play claims from a Tencent Meeting MP4 token without altering signatures."""
    cleaned = safe_url(source, True)
    parsed = urlsplit(cleaned)
    if not parsed.path.lower().endswith('.mp4'):
        raise tracks.CourseError('需要腾讯会议播放器提供的 .mp4 地址，请先登录播放页再获取', 400, 'tencent_mp4_required')
    token = parse_qs(parsed.query).get('token', [None])[0]
    if not token:
        raise tracks.CourseError('媒体链接缺少访问 token，请重新从播放页获取', 400, 'tencent_token_missing')
    try:
        raw = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))
        decoder = zlib.decompressobj()
        decoded = decoder.decompress(raw, 65537)
        if len(decoded) > 65536 or not decoder.eof:
            raise ValueError('claim size')
        claims = json.loads(decoded)
    except Exception:
        raise tracks.CourseError('腾讯会议媒体 token 格式不受支持或已损坏', 400, 'tencent_token_invalid') from None
    if not isinstance(claims, dict):
        raise tracks.CourseError('腾讯会议媒体 token 声明无效', 400, 'tencent_token_invalid')
    fields = str(claims.get('TLS.action', '')).split('|')
    if len(fields) < 2 or fields[0] != 'Play':
        raise tracks.CourseError('媒体 token 中不包含受支持的 Play 地址', 400, 'tencent_token_invalid')
    try:
        target = urlsplit(fields[1])
        host = (target.hostname or '').lower()
        target_port = target.port
    except ValueError:
        raise tracks.CourseError('媒体 token 目标地址无效', 403, 'tencent_url_denied') from None
    if target.scheme != 'https' or not host.endswith('.file.myqcloud.com'):
        raise tracks.CourseError('媒体 token 指向非预期域名，已拒绝下载', 403, 'tencent_url_denied')
    if (target.path != parsed.path or target.query or target.fragment
            or target.username or target.password or target_port is not None):
        raise tracks.CourseError('媒体 token 目标路径与链接不一致或包含不支持字段', 403, 'tencent_url_denied')
    resolved = safe_url(urlunsplit((target.scheme, target.netloc, target.path, parsed.query, '')), True)
    info = {
        'host': host,
        'filename': Path(target.path).name,
        'view': media_view(target.path),
        'expires_claim': claims.get('TLS.expire_after'),
    }
    return resolved, info


def _is_zlib_json_token(token):
    try:
        raw = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))
        decoder = zlib.decompressobj()
        decoded = decoder.decompress(raw, 65537)
        return len(decoded) <= 65536 and decoder.eof and isinstance(json.loads(decoded), dict)
    except Exception:
        return False


def prepare_media_download(source):
    """Resolve Play-token recording URLs to .file.myqcloud.com while keeping direct CDN exports working."""
    cleaned = safe_url(source, True)
    parsed = urlsplit(cleaned)
    host = (parsed.hostname or '').lower()
    token = parse_qs(parsed.query).get('token', [None])[0]
    if token and parsed.path.lower().endswith('.mp4'):
        try:
            resolved, info = resolve_recording_url(cleaned)
            return resolved, info, True
        except tracks.CourseError:
            if _is_zlib_json_token(token) or host == 'meeting.tencent.com' or host.endswith('.meeting.tencent.com'):
                raise
    info = {
        'host': host,
        'filename': Path(parsed.path).name,
        'view': media_view(parsed.path),
        'expires_claim': None,
    }
    return cleaned, info, False


def select_best_media_url(urls):
    """Prefer _screen.mp4 over other MP4s and _speaker.mp4; ignore HLS/blob URLs."""
    ranked = []
    order = {'screen': 0, 'other': 1, 'speaker': 2}
    seen = set()
    for raw in urls:
        if not isinstance(raw, str) or not raw or raw in seen or '.m3u8' in raw.lower():
            continue
        seen.add(raw)
        if not _is_media(raw):
            continue
        try:
            resolved, info, is_play_token = prepare_media_download(raw)
        except tracks.CourseError:
            continue
        ranked.append((order.get(info['view'], 1), 0 if is_play_token else 1, resolved, info, is_play_token))
    if not ranked:
        return None
    ranked.sort(key=lambda item: (item[0], item[1]))
    _, _, resolved, info, is_play_token = ranked[0]
    return resolved, info, is_play_token


def safe_filename(value):
    if not isinstance(value, str) or not value.strip():
        raise tracks.CourseError('请填写录像文件名')
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', value)
    name = re.sub(r'\.{2,}', '_', name).strip(' .')[:160].rstrip(' .')
    name = re.sub(r'_+', '_', name)
    if name.lower().endswith('.mp4'):
        name = name[:-4].rstrip(' .')
    while len(name.encode('utf-8')) > 220:
        name = name[:-1]
    if not name.strip('_') or re.fullmatch(r'(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?', name, re.I):
        raise tracks.CourseError('录像文件名无效')
    return name + '.mp4'


def authorized_directory(root, raw):
    directory = tracks.local_path(raw)
    roots = [Path(p) for p in tracks.validate_roots(llm.authorized_course_roots(), Path(root))]
    if not any(tracks.within(directory, p) for p in roots):
        raise tracks.CourseError('存储目录不在已授权课程目录内，请先在设置中心授权', 403, 'tencent_save_dir_denied')
    try:
        tracks.check_components(directory)
    except OSError:
        raise tracks.CourseError('存储目录不存在，请先创建并授权该目录') from None
    if not directory.is_dir():
        raise tracks.CourseError('存储位置必须是文件夹')
    if any(tracks.within(directory, p) for p in tracks.protected(Path(root))):
        raise tracks.CourseError('不能写入受保护目录', 403)
    return directory


def browser_executable():
    choices = [shutil.which(n) for n in ('msedge', 'chrome', 'google-chrome')]
    for env, tail in [('PROGRAMFILES(X86)', 'Microsoft/Edge/Application/msedge.exe'),
                      ('PROGRAMFILES', 'Microsoft/Edge/Application/msedge.exe'),
                      ('PROGRAMFILES', 'Google/Chrome/Application/chrome.exe'),
                      ('LOCALAPPDATA', 'Microsoft/Edge/Application/msedge.exe')]:
        choices.append(str(Path(os.environ.get(env, '')) / tail))
    return next((p for p in choices if p and Path(p).is_file()), None)


class CDP:
    """Small bounded RFC6455 client for this process's loopback CDP endpoint."""
    def __init__(self, url, port):
        u = urlsplit(url)
        if u.scheme != 'ws' or u.hostname not in ('127.0.0.1', 'localhost') or u.port != port:
            raise tracks.CourseError('浏览器调试连接无效')
        self.sock = socket.create_connection(('127.0.0.1', port), 10)
        self.sock.settimeout(15)
        self.file = self.sock.makefile('rb')
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f'GET {u.path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n'
                           f'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n'
                           'Sec-WebSocket-Version: 13\r\n\r\n').encode())
        expected = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        first = self.file.readline(4096)
        headers = {}
        for _ in range(50):
            line = self.file.readline(8192)
            if line == b'\r\n':
                break
            k, _, v = line.decode('latin1').partition(':')
            headers[k.lower()] = v.strip()
        if b' 101 ' not in first or headers.get('sec-websocket-accept') != expected:
            self.close()
            raise tracks.CourseError('无法连接辅助浏览器')
        self.serial = 0

    def close(self):
        self.file.close()
        self.sock.close()

    def read(self, size):
        data = self.file.read(size)
        if len(data) != size:
            raise tracks.CourseError('辅助浏览器连接已关闭')
        return data

    def send(self, payload, opcode=1):
        mask = os.urandom(4)
        n = len(payload)
        header = bytes([128 | opcode, 128 | (n if n < 126 else 126 if n < 65536 else 127)])
        if n >= 126:
            header += struct.pack('!H' if n < 65536 else '!Q', n)
        self.sock.sendall(header + mask + bytes(v ^ mask[i % 4] for i, v in enumerate(payload)))

    def call(self, method, params=None):
        self.serial += 1
        self.send(json.dumps({'id': self.serial, 'method': method, 'params': params or {}}).encode())
        start, fragments = time.monotonic(), bytearray()
        while time.monotonic() - start < 20:
            a, b = self.read(2)
            n = b & 127
            if b & 128:
                raise tracks.CourseError('浏览器消息格式无效')
            if n == 126:
                n = struct.unpack('!H', self.read(2))[0]
            elif n == 127:
                n = struct.unpack('!Q', self.read(8))[0]
            if n > 8 * 1024**2 or len(fragments) + n > 8 * 1024**2:
                raise tracks.CourseError('浏览器页面数据过大')
            body, opcode = self.read(n), a & 15
            if opcode == 8:
                raise tracks.CourseError('辅助浏览器连接已关闭')
            if opcode == 9:
                self.send(body, 10)
                continue
            if opcode == 10:
                continue
            fragments.extend(body)
            if not a & 128:
                continue
            packet = json.loads(fragments)
            fragments.clear()
            if packet.get('id') == self.serial:
                if packet.get('error'):
                    raise tracks.CourseError('浏览器操作失败，请完成登录后重试')
                return packet.get('result', {})
        raise tracks.CourseError('浏览器响应超时')


# Static expressions only. No page-supplied code, tokens, cookies or storage reads.
SCAN_JS = r'''(() => {
 const visible=e=>!!(e.getClientRects().length && getComputedStyle(e).visibility!=='hidden');
 const controls=[...document.querySelectorAll('button,a,[role="button"]')].filter(visible);
 const exports=controls.filter(e=>/^(导出|下载|下载至本地|导出全部|全部导出|Export|Download)(\s|$)/i.test((e.innerText||e.textContent||'').trim()));
 const allowed=exports.some(e=>!e.disabled && e.getAttribute('aria-disabled')!=='true' && !/disabled/.test(e.className||''));
 const links=[...document.querySelectorAll('a[href]')].filter(visible).map(e=>({url:e.href,title:(e.innerText||e.title||'').trim(),download:e.hasAttribute('download')}));
 const videos=[...document.querySelectorAll('video')];
 for(const frame of document.querySelectorAll('iframe')){
   try{if(frame.contentDocument)videos.push(...frame.contentDocument.querySelectorAll('video'));}catch{}
 }
 const videoUrls=[...new Set(videos.map(v=>v.currentSrc||v.src||'').filter(Boolean))];
 const durVideo=videos.find(v=>Number.isFinite(v.duration)&&v.duration>0)||videos[0];
 const heading=[...document.querySelectorAll('[data-testid="record-title"],.record-title,h1')].find(visible);
 return {url:location.href,title:heading?.innerText?.trim()||document.title,allowed,links:links.slice(0,300),
   video:videoUrls[0]||'',videos:videoUrls.slice(0,20),
   duration:durVideo && Number.isFinite(durVideo.duration) ? durVideo.duration : null};
})()'''


class BrowserSession:
    def __init__(self):
        self.lock = threading.Lock()
        self.process = None
        self.profile = None
        self.port = None
        self.inventory = {}
        self.current_url = ''
        self.requested_url = ''

    def targets(self):
        request = urllib.request.Request(f'http://127.0.0.1:{self.port}/json/list')
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(request, timeout=3) as response:
            return json.loads(response.read(1024 * 1024))

    @contextmanager
    def page(self):
        if not self.process or self.process.poll() is not None:
            raise tracks.CourseError('请先打开辅助浏览器并完成登录', 409, 'tencent_session_missing')
        targets = [t for t in self.targets() if t.get('type') == 'page'
                   and t.get('url', '').startswith('https://')]
        target = next((t for t in targets if _is_share(t.get('url'))), None)
        if target is None:
            raise tracks.CourseError('请在辅助浏览器打开腾讯会议录制分享页')
        client = CDP(target['webSocketDebuggerUrl'], self.port)
        try:
            yield client
        finally:
            client.close()

    def close(self):
        if self.process and self.process.poll() is None:
            # Only our dedicated profile's process tree; never the user's regular browser.
            if os.name == 'nt':
                subprocess.run(['taskkill', '/PID', str(self.process.pid), '/T', '/F'],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               creationflags=subprocess.CREATE_NO_WINDOW, timeout=10, check=False)
            else:
                self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
        if self.profile:
            for _ in range(10):
                shutil.rmtree(self.profile, ignore_errors=True)
                if not Path(self.profile).exists():
                    break
                time.sleep(.2)
            if Path(self.profile).exists():
                self.process = None
                self.inventory.clear()
                self.current_url = ''
                raise tracks.CourseError('浏览器已关闭，临时登录目录仍被占用，请稍后再次关闭以完成清理', 503)
        self.process, self.profile = None, None
        self.inventory.clear()
        self.current_url = ''
        self.requested_url = ''

    def open(self, url):
        url = safe_url(url)
        executable = browser_executable()
        if not executable:
            raise tracks.CourseError('未找到 Microsoft Edge 或 Chrome，请先安装浏览器', 503)
        self.close()
        self.profile = tempfile.mkdtemp(prefix='studyone-tencent-')
        try:
            # Port=0 avoids a port-claim race; Chromium reports the actual loopback port.
            self.process = subprocess.Popen([executable, '--remote-debugging-address=127.0.0.1',
                '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
                '--disable-extensions', '--disable-sync', f'--user-data-dir={self.profile}', url],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            active = Path(self.profile) / 'DevToolsActivePort'
            for _ in range(80):
                if self.process.poll() is not None:
                    break
                try:
                    self.port = int(active.read_text().splitlines()[0])
                    self.current_url = url
                    self.requested_url = url
                    return {'ok': True, 'session_active': True, 'current_url': url,
                            'message': '请在打开的浏览器扫码登录，再扫描录制列表'}
                except (OSError, ValueError, IndexError):
                    time.sleep(.1)
            raise tracks.CourseError('辅助浏览器未能启动调试连接', 503)
        except Exception:
            self.close()
            raise

    def snapshot(self, client):
        result = client.call('Runtime.evaluate', {'expression': SCAN_JS, 'returnByValue': True})
        if result.get('exceptionDetails'):
            raise tracks.CourseError('页面尚未就绪，请稍后重试')
        data = result.get('result', {}).get('value') or {}
        self.current_url = safe_url(data.get('url', ''))
        return data

    def scan(self, url):
        url = safe_url(url)
        if self.requested_url and url != self.requested_url:
            raise tracks.CourseError('分享链接已更换，请重新打开登录窗口', 409)
        with self.page() as client:
            data = self.snapshot(client)
        rows = []
        for link in data.get('links', []):
            if _is_share(link.get('url')) and re.search(r'/(cw|crm|record|recording)/', link['url']):
                rows.append({'title': link.get('title') or '录制', 'share_url': safe_url(link['url'])})
        if not rows:
            rows = [{'title': data.get('title') or '录制', 'share_url': self.current_url}]
        inventory = {}
        has_subtitles = any(l.get('download') and re.search(r'\.(?:srt|vtt)(?:\?|$)', l.get('url', ''), re.I)
                            and _is_media(l['url']) for l in data.get('links', []))
        detected = select_best_media_url([*(data.get('videos') or []), data.get('video', '')])
        detected_view = detected[1]['view'] if detected else ''
        for row in rows:
            rid = hashlib.sha256(row['share_url'].encode()).hexdigest()[:24]
            if rid not in inventory:
                is_current = row['share_url'] == self.current_url
                inventory[rid] = {'id': rid, **row, 'duration': data.get('duration') if is_current else None, 'date': '',
                                  'video_url': '', 'video_view': detected_view if is_current else '',
                                  'has_transcript': has_subtitles and is_current}
        self.inventory = inventory
        return {'ok': True, 'page_title': data.get('title', ''), 'items': list(inventory.values()),
                'message': '仅列出当前页面可见录制；未加载条目请在浏览器翻页后重新扫描'}

    def export_source(self, rid):
        row = self.inventory.get(rid)
        if not row:
            raise tracks.CourseError('录制不在当前扫描列表中，请重新扫描', 409)
        with self.page() as client:
            data = self.snapshot(client)
            if safe_url(data['url']) != row['share_url']:
                client.call('Page.navigate', {'url': row['share_url']})
                for _ in range(80):
                    time.sleep(.1)
                    data = self.snapshot(client)
                    if safe_url(data['url']) == row['share_url'] and (
                            data.get('allowed') or select_best_media_url([*(data.get('videos') or []), data.get('video', '')])):
                        break
            if safe_url(data['url']) != row['share_url']:
                raise tracks.CourseError('页面尚未切换到目标录制，请稍后重试', 409)
            urls = [l['url'] for l in data.get('links', [])
                    if l.get('download') or re.search(r'\.mp4(?:\?|$)', l.get('url', ''), re.I)]
            urls.extend(data.get('videos') or [])
            urls.append(data.get('video', ''))
            selected = select_best_media_url(urls)
            if not data.get('allowed'):
                # Allow authorized playback URLs that carry a verified Tencent Play token,
                # while still rejecting unverified direct sources when export is disabled.
                if not selected or not selected[2]:
                    raise tracks.CourseError('录制未开放下载，或页面尚未就绪；请让分享者开启下载权限或播放后重试', 403,
                                             'tencent_download_not_allowed')
            if not selected:
                raise tracks.CourseError('当前页面未提供可直接导出的 MP4；请在网页播放后复制 _screen.mp4 地址或使用本地导入',
                                         409, 'tencent_export_required')
            media = selected[0]
            subtitles = next((l['url'] for l in data.get('links', []) if l.get('download')
                              and re.search(r'\.(?:srt|vtt)(?:\?|$)', l['url'], re.I)
                              and _is_media(l['url'])), None)
            return media, subtitles


def _is_share(url):
    try:
        safe_url(url)
        return True
    except tracks.CourseError:
        return False


def _is_media(url):
    try:
        safe_url(url, True)
        return True
    except tracks.CourseError:
        return False


def session(root):
    with _LOCK:
        key = str(Path(root).resolve())
        return _SESSIONS.setdefault(key, BrowserSession())


def status(root):
    roots = tracks.validate_roots(llm.authorized_course_roots(), Path(root))
    default = next((p for p in roots if Path(p) == Path('D:/CityU')), roots[0] if roots else '')
    current = session(root)
    return {'browser_available': bool(browser_executable()),
            'session_active': bool(current.process and current.process.poll() is None),
            'current_url': current.current_url, 'default_save_dir': default, 'authorized_roots': roots}


class PinnedHTTPS(http.client.HTTPSConnection):
    def connect(self):
        answers = socket.getaddrinfo(self.host, 443, type=socket.SOCK_STREAM)
        if not answers or any(not ipaddress.ip_address(a[4][0]).is_global for a in answers):
            raise tracks.CourseError('下载地址解析到受限网络', 403, 'tencent_network_denied')
        # Connect to the validated address, retaining hostname TLS verification/SNI.
        family, kind, protocol, _, address = answers[0]
        raw = socket.socket(family, kind, protocol)
        try:
            raw.settimeout(self.timeout)
            raw.connect(address)
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except Exception:
            raw.close()
            raise


@contextmanager
def download_response(url):
    connection = None
    try:
        url, _, _ = prepare_media_download(url)
        for _ in range(6):
            url = safe_url(url, True)
            u = urlsplit(url)
            connection = PinnedHTTPS(u.hostname, timeout=60, context=ssl.create_default_context())
            connection.request('GET', u.path + ('?' + u.query if u.query else ''),
                               headers={'Referer': 'https://meeting.tencent.com/',
                                        'User-Agent': 'Mozilla/5.0',
                                        'Accept-Encoding': 'identity'})
            response = connection.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                next_url = safe_url(urljoin(url, response.getheader('Location', '')), True)
                connection.close()
                url = next_url
                continue
            if response.status != 200:
                raise tracks.CourseError('录像导出链接失效或无权限，请回播放页重新获取地址', 409, 'tencent_download_failed')
            yield response
            return
        raise tracks.CourseError('下载重定向过多')
    finally:
        if connection:
            connection.close()


def download(url, file, limit=MAX_VIDEO, guard=None):
    total, started = 0, time.monotonic()
    with download_response(url) as response:
        length = response.getheader('Content-Length')
        expected = int(length) if length and length.isdigit() else None
        if expected is not None and not 0 < expected <= limit:
            raise tracks.CourseError('下载文件大小超限')
        while True:
            if guard:
                guard()
            if time.monotonic() - started > 1800:
                raise tracks.CourseError('下载超时，请重试')
            chunk = response.read(min(1024 * 1024, limit - total + 1))
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise tracks.CourseError('下载文件大小超限')
            file.write(chunk)
        if not total or expected is not None and expected != total:
            raise tracks.CourseError('下载不完整，请重新扫描后重试')
    return total


def transcript_text(text):
    """Keep only genuine timed SRT/VTT cues, preserving explicit ends and gaps."""
    timestamp = r'(?:\d{1,4}:)?\d{2}:\d{2}[.,]\d{3}'
    cue = re.compile(rf'(?m)^({timestamp})\s*-->\s*({timestamp})[^\n]*\n(.*?)(?=\n\s*\n|\Z)', re.S)
    def seconds(value):
        parts = value.replace(',', '.').split(':')
        h, m, s = parts if len(parts) == 3 else ['0', *parts]
        if int(m) > 59 or float(s) >= 60:
            raise tracks.CourseError('云转写时间戳无效')
        return int(h) * 3600 + int(m) * 60 + float(s)
    lines, last = [], -1
    for match in cue.finditer(text.replace('\r', '')):
        start, end = seconds(match[1]), seconds(match[2])
        words = re.sub(r'<[^>]*>', '', match[3]).strip().replace('\n', ' ')
        words = words.replace('<!--', '').replace('-->', '')
        if not words:
            continue
        if not math.isfinite(start) or start < last or end <= start:
            raise tracks.CourseError('云转写时间范围或内容无效')
        last = start
        clock = f'{int(start)//3600:02}:{int(start)//60%60:02}:{int(start)%60:02}'
        lines.append(f'[{clock}] {words} <!-- segment_id=tm-{len(lines)} start_s={start} end_s={end} -->')
    if not lines:
        raise tracks.CourseError('云转写没有真实时间戳，改用本机转写')
    return '\n'.join(lines) + '\n'


@contextmanager
def locked_directory(root, directory):
    """Prevent Windows reparse/rename swaps while a download is being published."""
    directory = authorized_directory(root, str(directory))
    handles = []
    descriptor = None
    try:
        if os.name == 'nt':
            import ctypes
            from ctypes import wintypes
            create = ctypes.windll.kernel32.CreateFileW
            create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                               wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
            create.restype = wintypes.HANDLE
            for part in (*reversed(directory.parents), directory):
                handle = create(str(part), 0x80, 3, None, 3, 0x02000000, None)
                if handle == wintypes.HANDLE(-1).value:
                    raise tracks.CourseError('存储目录被占用或不可写')
                handles.append(handle)
        else:
            descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        authorized_directory(root, str(directory))
        if descriptor is not None and os.fstat(descriptor).st_ino != directory.stat().st_ino:
            raise tracks.CourseError('存储目录身份变化', 403)
        yield descriptor
    finally:
        if handles:
            import ctypes
            from ctypes import wintypes
            close = ctypes.windll.kernel32.CloseHandle
            close.argtypes = (wintypes.HANDLE,)
            for handle in reversed(handles):
                close(handle)
        if descriptor is not None:
            os.close(descriptor)


def write_download(root, directory, name, url, *, subtitle=False):
    if (not isinstance(name, str) or not name or '..' in name
            or re.search(r'[/\\:\x00-\x1f]', name) or name != Path(name).name):
        raise tracks.CourseError('下载文件名无效')
    target = directory / name
    temporary = directory / ('.studyone-' + secrets.token_hex(12) + '.part')
    with locked_directory(root, directory) as descriptor:
        published = False
        try:
            if target.exists() or target.is_symlink():
                raise tracks.CourseError('同名文件已存在，请更改名称；不会覆盖原文件', 409, 'tencent_file_exists')
            fd = (os.open(temporary.name, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600,
                          dir_fd=descriptor) if descriptor is not None else
                  os.open(temporary, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_BINARY, 0o600))
            with os.fdopen(fd, 'w+b') as file:
                def guard():
                    authorized_directory(root, str(directory))
                    if tracks._opened_path(file) != temporary or os.fstat(file.fileno()).st_nlink != 1:
                        raise tracks.CourseError('下载目标身份变化', 403)
                download(url, file, 8 * 1024**2 if subtitle else MAX_VIDEO, guard=guard)
                file.flush()
                os.fsync(file.fileno())
                if tracks._opened_path(file) != temporary or os.fstat(file.fileno()).st_nlink != 1:
                    raise tracks.CourseError('下载目标身份变化', 403)
                if subtitle:
                    file.seek(0)
                    text = transcript_text(file.read().decode('utf-8-sig')).encode('utf-8')
                    file.seek(0)
                    file.write(text)
                    file.truncate()
                    file.flush()
                    os.fsync(file.fileno())
                else:
                    file.seek(0)
                    if file.read(12)[4:8] != b'ftyp':
                        raise tracks.CourseError('导出内容不是 MP4 录像')
            authorized_directory(root, str(directory))
            if descriptor is not None:
                os.link(temporary.name, target.name, src_dir_fd=descriptor,
                        dst_dir_fd=descriptor, follow_symlinks=False)
            else:
                os.rename(temporary, target)  # Windows rename refuses an existing target, including exFAT.
            published = True
            return target
        finally:
            try:
                if descriptor is not None:
                    os.unlink(temporary.name, dir_fd=descriptor)
                elif not published:
                    temporary.unlink(missing_ok=True)
            except FileNotFoundError:
                pass


def _submit_downloaded_video(track, directory, title, name, media, subtitle, mode, enabled, pdf, manager, config,
                             result):
    resolved_media, info, _ = prepare_media_download(media)
    video = write_download(track.context.root, directory, name, resolved_media)
    result['saved_video_path'] = str(video)
    result['video_view'] = info['view']
    warnings = []
    if info['view'] == 'speaker':
        warnings.append('当前下载为说话人画面（_speaker.mp4），未检测到共享屏幕（_screen.mp4）；若需 PPT 画面请从播放页获取 _screen.mp4 地址')
    asset = track.link({'kind': 'video', 'path': str(video), 'display_name': title})
    request = {'mode': 'video_slides', 'title': title, 'video_asset_id': asset['asset_id'],
               'enable_pass_b': enabled, **({'pdf_asset_id': pdf} if pdf else {})}
    if mode == 'prefer_cloud_transcript' and subtitle:
        try:
            words = write_download(track.context.root, directory, Path(name).stem + '.txt', subtitle, subtitle=True)
            result['saved_transcript_path'] = str(words)
            text_asset = track.link({'kind': 'transcript', 'path': str(words)})
            request.update(mode='transcript_slides', transcript_asset_id=text_asset['asset_id'])
        except (OSError, ValueError, tracks.CourseError):
            warnings.append('云转写未能导出为带时间戳文本，改用本机 GPU 转写')
    if warnings:
        result['warning'] = '；'.join(warnings)
    state = manager.submit(track, request, config)
    result.update(lec_id=state['lec_id'], status=state['status'])


def import_items(track, payload, manager, config):
    directory = authorized_directory(track.context.root, payload.get('save_dir'))
    direct_url = str(payload.get('direct_media_url') or '').strip()
    items = payload.get('items')
    mode = payload.get('transcript_mode', 'auto_gpu')
    if mode not in ('auto_gpu', 'prefer_cloud_transcript'):
        raise tracks.CourseError('转写方式无效')
    enabled = payload.get('enable_pass_b', True)
    if type(enabled) is not bool:
        raise tracks.CourseError('视觉核对选项无效')
    pdf = payload.get('pdf_asset_id') or None
    if pdf and pdf != 'auto':
        track.asset(pdf, 'pdf')
    if direct_url:
        resolved_media, info = resolve_recording_url(direct_url)
        raw_title = str(payload.get('title') or '').strip() or Path(info['filename']).stem
        title = tracks.text_field(raw_title, 200, required=True)
        name = safe_filename(payload.get('filename') or title)
        result = {'id': 'direct', 'title': title, 'saved_video_path': '', 'saved_transcript_path': ''}
        try:
            _submit_downloaded_video(track, directory, title, name, resolved_media, None,
                                     mode, enabled, pdf, manager, config, result)
        except tracks.CourseError as exc:
            result.update(status='failed', error=str(exc), code=exc.code)
        except (OSError, ValueError, http.client.HTTPException):
            result.update(status='failed', error='导入未完成：请检查链接是否过期、重名文件及媒体环境；已保存文件会保留')
        return {'ok': True, 'results': [result]}
    if not isinstance(items, list) or not 1 <= len(items) <= 20:
        raise tracks.CourseError('一次请选择 1–20 条录制')
    browser = session(track.context.root)
    if not browser.lock.acquire(blocking=False):
        raise tracks.CourseError('腾讯会议导入或浏览器操作正在进行', 409)
    results = []
    try:
        # Validate the whole selection before any network or filesystem mutation.
        selected = []
        for item in items:
            if not isinstance(item, dict) or item.get('id') not in browser.inventory:
                raise tracks.CourseError('录制不在当前扫描列表中，请重新扫描', 409)
            row = browser.inventory[item['id']]
            if item.get('share_url') and safe_url(item['share_url']) != row['share_url']:
                raise tracks.CourseError('录制链接与扫描结果不一致', 409)
            title = tracks.text_field(item.get('title') or row['title'], 200, required=True)
            name = safe_filename(item.get('filename') or title)
            if name.casefold() in {s[2].casefold() for s in selected}:
                raise tracks.CourseError('选中的录像文件名重复，请分别重命名')
            selected.append((row, title, name))
        for row, title, name in selected:
            result = {'id': row['id'], 'title': title, 'saved_video_path': '', 'saved_transcript_path': ''}
            try:
                media, subtitle = browser.export_source(row['id'])
                _submit_downloaded_video(track, directory, title, name, media, subtitle,
                                         mode, enabled, pdf, manager, config, result)
            except tracks.CourseError as exc:
                result.update(status='failed', error=str(exc), code=exc.code)
            except (OSError, ValueError, http.client.HTTPException):
                # Signed URLs and browser internals must not leak through provider exceptions.
                result.update(status='failed', error='导入未完成：请检查下载权限、重名文件及媒体环境；已保存文件会保留')
            results.append(result)
    finally:
        browser.lock.release()
    return {'ok': True, 'results': results}


def browser_action(root, action, payload):
    browser = session(root)
    if not browser.lock.acquire(blocking=False):
        raise tracks.CourseError('辅助浏览器正在处理请求，请稍后重试', 409)
    try:
        if action == 'open':
            return browser.open(payload.get('share_url'))
        if action == 'scan':
            return browser.scan(payload.get('share_url'))
        if action == 'close':
            browser.close()
            return {'ok': True, 'session_active': False}
        raise tracks.CourseError('腾讯会议操作无效', 404)
    except tracks.CourseError:
        raise
    except (OSError, ValueError, KeyError):
        raise tracks.CourseError('辅助浏览器操作失败，请重新打开登录窗口', 503) from None
    finally:
        browser.lock.release()


def _shutdown():
    for browser in list(_SESSIONS.values()):
        try:
            browser.close()
        except Exception:
            pass


atexit.register(_shutdown)
