// Real browser DOM regression test. No app server, user data, models or network services.
// Run: node tools/test_youtube_receipt_flow.cjs
// Optional: STUDYONE_TEST_BROWSER=/path/to/chromium (Edge/Chrome also supported).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

async function scenarios() {
  const checks = [];
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const browserTimeout = window.setTimeout.bind(window);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => browserTimeout(resolve, 0)); };
  const el = id => document.getElementById(id);
  const change = (id, value) => {
    const node = el(id);
    check(node, `Missing actual DOM element ${id}`);
    node.value = value;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const tracks = [{ track_id: 'a', title: 'Course A' }, { track_id: 'b', title: 'Course B' }];
  const db = { a: [], b: [] };
  // Parent /api/health contract: ready is configuration readiness, never a probe.
  let settings = { text: { channel: 'api', provider: 'api', model: 'text-fixture', ready: true, connection_tested: false },
    vision: { channel: 'agy', provider: 'agy', model: 'vision-fixture', ready: true, connection_tested: false } };
  let receipt = { lec_id: 'yt-1', status: 'queued', title: 'YouTube fixture' };
  let importStatus = 202;
  const calls = [];
  let gate = null;
  const hold = match => {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    gate = { match, promise, release, hit: false };
    return gate;
  };
  let timerId = 0;
  const timers = new Map();
  window.setTimeout = fn => { timers.set(++timerId, fn); return timerId; };
  window.clearTimeout = id => timers.delete(id);
  window.setInterval = () => ++timerId;
  window.clearInterval = () => {};
  window.fetch = async (url, options = {}) => {
    const route = String(url);
    const tid = route.match(/\/tracks\/([^/]+)/)?.[1];
    const lid = route.match(/\/lectures\/([^/]+)/)?.[1];
    calls.push({ url: route, method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
    // Snapshot the response before holding it, as a real old-track response would be.
    let data, status = 200;
    if (route === '/api/health') data = structuredClone(settings);
    else if (route.startsWith('/api/workspaces/code/authorized-browse')) data = { roots: [], quick_lectures: [] };
    else if (route.endsWith('/assets')) data = { assets: [{ asset_id: 'video-1', kind: 'video', display_name: 'fixture.mp4' }] };
    else if (route.endsWith('/lectures')) data = { lectures: structuredClone(db[tid]) };
    else if (route.endsWith('/youtube/import')) {
      status = importStatus;
      data = structuredClone(receipt);
      if (status === 202) db[tid] = [structuredClone(receipt)];
    } else if (route.endsWith('/lectures/ingest')) {
      status = 202; data = { lec_id: 'local-1', status: 'queued' }; db[tid] = [data];
    } else if (route.endsWith('/status')) data = structuredClone(db[tid].find(l => l.lec_id === lid) || { lec_id: lid, status: 'failed', error: { message: 'fixture missing' } });
    else if (route.endsWith('/cancel')) data = { lec_id: lid, status: 'cancelled' };
    else if (route.endsWith('/framework?draft')) data = { draft_version: 'v1', nodes: [{ node_id: 'n1', title: 'Fixture node' }], edges: [] };
    else throw new Error(`Unexpected fixture request: ${route}`);
    const activeGate = gate;
    if (activeGate && !activeGate.hit && route.includes(activeGate.match)) {
      activeGate.hit = true;
      await activeGate.promise;
    }
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };
  let openedSettings;
  window.StudyOneSettings = { open: opts => { openedSettings = opts; } };
  const c = StudyOneCourseIngest.createModalController(document);
  const open = async (trackId = 'a', lectureId) => {
    await c.open({ tracks, trackId, lectureId, autoLoadQuick: false });
    await settle();
  };
  const youtube = () => {
    change('s1-ingest-mode', 'youtube');
    change('s1-yt-url', 'https://www.youtube.com/watch?v=abcdefghijk');
    change('s1-yt-transcript', 'Synthetic text without timing.');
  };
  const submit = async () => { el('s1-ingest-start-btn').click(); await settle(); };
  const imports = () => calls.filter(c => c.url.endsWith('/youtube/import'));
  const tick = async () => {
    const next = timers.entries().next().value;
    check(next, 'Expected scheduled poll');
    timers.delete(next[0]);
    await next[1]();
    await settle();
  };

  await open(); youtube(); await submit();
  check(imports().length === 1 && c.getState().currentLecId === 'yt-1', '202 must register accepted lecture');
  check(el('s1-ingest-note').textContent.includes('已受理'), '202 must display accepted receipt');
  check(!document.body.textContent.includes('受理失败'), 'Accepted request cannot appear rejected');
  db.a[0].status = 'running'; await tick();
  check(c.getState().currentStatus.status === 'running', 'Scheduled polling must render running');
  check(el('s1-ingest-progress-slot').querySelector('[data-prog-cancel="yt-1"]'), 'Real DOM must contain cancel action');
  c.close(); check(timers.size === 1, 'Closing keeps one background poll for the active queue');
  await open();
  check(c.getState().currentLecId === 'yt-1' && c.getState().currentStatus.status === 'running', 'Reopen restores accepted receipt');
  db.a[0].status = 'draft_ready'; await tick();
  check(c.getState().draftFramework?.draft_version === 'v1', 'Poll must fetch ready framework');
  check(el('s1-draft-preview-slot').textContent.includes('Fixture node'), 'Ready framework must appear in actual DOM');
  checks.push('202 → scheduled running poll → close/reopen → draft DOM');

  db.a = []; await open(); youtube();
  const duplicate = hold('/youtube/import');
  const beforeDuplicate = imports().length;
  await submit(); await submit();
  check(duplicate.hit && imports().length === beforeDuplicate + 1, 'Pending submit must block duplicate clicks');
  duplicate.release(); await settle(); gate = null;
  db.a[0] = { ...db.a[0], status: 'failed', error: 'Synthetic model build failure' };
  await tick();
  check(c.getState().currentStatus.status === 'failed', 'Accepted receipt must transition to build failure');
  check(el('s1-ingest-progress-slot').textContent.includes('Synthetic model build failure'), 'Build error must appear in progress card');
  check(!el('s1-ingest-note').textContent.includes('受理失败'), 'Build error must remain distinct from submission rejection');
  checks.push('duplicate submit + accepted build failure');

  db.a = []; await open(); youtube(); importStatus = 400; receipt = { error: 'Synthetic rejected URL' };
  await submit();
  check(el('s1-ingest-note').textContent.includes('受理失败') && c.getState().trackedCount === 0, 'HTTP rejection must not register a lecture');
  checks.push('submission rejection');

  db.a = [{ lec_id: 'conflict', status: 'running' }]; await open(); youtube();
  importStatus = 409; receipt = { code: 'ingest_active', error: 'Already running', lec_id: 'conflict' };
  await submit();
  check(c.getState().currentLecId === 'conflict' && el('s1-ingest-note').textContent.includes('恢复'), '409 active conflict must restore receipt');
  checks.push('409 active receipt restore');

  importStatus = 202; receipt = { lec_id: 'late-import', status: 'queued' };
  db.a = []; db.b = []; await open(); youtube();
  const lateImport = hold('/youtube/import'); await submit();
  change('s1-ingest-track', 'b'); await settle();
  lateImport.release(); await settle(); gate = null;
  check(c.getState().trackId === 'b' && c.getState().trackedCount === 0 && !c.getState().currentLecId, 'Late import must not enter destination track');
  check(!el('s1-ingest-note').textContent.includes('已受理'), 'Late import cannot set destination note');
  checks.push('actual track selector guards late import');

  await open('a', 'late-import');
  const latePoll = hold('/late-import/status'); const polling = c.pollOnce(); await settle();
  const pollCallsStart = calls.length;
  await open('b'); latePoll.release(); await polling; await settle(); gate = null;
  check(c.getState().trackId === 'b' && c.getState().trackedCount === 0, 'Old-track poll cannot mutate destination');
  check(!calls.slice(pollCallsStart).some(call => call.url.includes('/tracks/b/lectures/late-import')), 'Old lecture must never be requested against new track');
  checks.push('stale poll source-track isolation');

  await open('a', 'late-import');
  const lateCancel = hold('/late-import/cancel');
  el('s1-ingest-progress-slot').querySelector('[data-prog-cancel="late-import"]').click(); await settle();
  await open('b'); lateCancel.release(); await settle(); gate = null;
  check(calls.some(call => call.url === '/api/workspaces/code/tracks/a/lectures/late-import/cancel'), 'Cancel must use original track');
  check(c.getState().trackedCount === 0, 'Late cancel response must not contaminate destination');
  const beforeForeignCancel = calls.length; await c.cancelIngest('late-import');
  check(calls.length === beforeForeignCancel, 'Foreign lecture cancel must be rejected locally');
  checks.push('DOM cancel captures source + foreign lecture guard');

  await open('a', 'late-import');
  const closedPoll = hold('/late-import/status'); const pendingClosedPoll = c.pollOnce(); await settle();
  c.close(); db.a[0].status = 'failed'; await open('a', 'late-import');
  closedPoll.release(); await pendingClosedPoll; gate = null;
  check(c.getState().currentStatus.status === 'failed', 'Close/reopen same track must invalidate previous generation');
  checks.push('same-track close/reopen invalidates old poll');

  db.a = [{ lec_id: 'busy', status: 'running' }, { lec_id: 'target', status: 'failed', error: { message: 'target failed' } }];
  await open('a', 'target');
  check(c.getState().currentLecId === 'target' && c.getState().currentStatus.lec_id === 'target', 'Specific lecture must override generic running fallback');
  await c.open({ trackId: 'a', lectureId: 'target' }); await settle();
  check(c.getState().currentLecId === 'target' && el('s1-ingest-track').value === 'a', 'Singer open({trackId,lectureId}) contract must work without tracks');
  await open('a', 'missing');
  check(!c.getState().currentLecId && el('s1-ingest-note').textContent.includes('找不到指定讲次'), 'Missing deep link must not silently restore another lecture');
  checks.push('explicit lecture deep link + missing lecture');

  db.a = []; db.b = []; await open('b');
  const lateList = hold('/tracks/a/lectures'); const openingA = open('a'); await settle();
  await open('b'); lateList.release(); await openingA; gate = null;
  check(c.getState().trackId === 'b' && !c.getState().currentLecId, 'Out-of-order open must keep latest track');
  checks.push('out-of-order track loading');

  db.a = [{ lec_id: 'ready-late', status: 'draft_ready' }];
  const lateFramework = hold('/ready-late/framework?draft');
  const openingDraft = open('a', 'ready-late'); await settle();
  check(lateFramework.hit, 'Deep link should request exact draft');
  await open('b'); lateFramework.release(); await openingDraft; gate = null;
  check(c.getState().trackId === 'b' && !c.getState().draftFramework, 'Late framework cannot populate destination draft');
  checks.push('stale draft response isolation');

  db.a = []; await open('a'); youtube(); importStatus = 400; receipt = { error: 'late rejection' };
  const rejectedLater = hold('/youtube/import'); await submit();
  await open('b'); rejectedLater.release(); await settle(); gate = null;
  check(!el('s1-ingest-note').textContent.includes('late rejection'), 'Old submission rejection cannot overwrite destination note');
  checks.push('stale rejection isolation');

  db.a = [{ lec_id: 'same-id', status: 'running' }]; db.b = [{ lec_id: 'same-id', status: 'running' }];
  await open('a', 'same-id');
  const detachedCancel = el('s1-ingest-progress-slot').querySelector('[data-prog-cancel="same-id"]');
  await open('b', 'same-id');
  const beforeDetached = calls.filter(call => call.url.endsWith('/cancel')).length;
  detachedCancel.click(); await settle();
  check(calls.filter(call => call.url.endsWith('/cancel')).length === beforeDetached, 'Detached old-track button cannot cancel a same-id lecture in new track');
  checks.push('detached cancel with colliding lecture IDs');

  db.a = []; db.b = []; importStatus = 202;
  settings.vision.ready = false; await open('a');
  change('s1-ingest-mode', 'video_slides');
  change('s1-ingest-title', 'Local fixture');
  const videoSelect = document.querySelector('[data-asset-pick="video"]');
  videoSelect.value = 'video-1'; videoSelect.dispatchEvent(new Event('change'));
  check(el('s1-channel-disclosure').textContent.includes('关键帧会发送') && el('s1-channel-disclosure').textContent.includes('vision-fixture'), 'Disclosure must name destination before import');
  const beforeLocal = calls.filter(call => call.url.endsWith('/lectures/ingest')).length;
  await submit();
  check(el('s1-ingest-note').textContent.includes('视觉通道尚未就绪'), 'Missing vision config must give actionable error');
  check(calls.filter(call => call.url.endsWith('/lectures/ingest')).length === beforeLocal, 'Unready vision must not submit');
  el('s1-channel-settings').click(); check(openedSettings.tab === 'vision', 'Configure action must open real vision tab');
  el('s1-disable-pass-b').click();
  check(!el('s1-enable-pass-b').checked, 'Visible pass-B off action must update hidden advanced checkbox');
  await submit();
  check(calls.findLast(call => call.url.endsWith('/lectures/ingest')).body.enable_pass_b === false, 'Pass-B off must reach request body');
  checks.push('channel disclosure + unready vision + actionable pass-B off');

  settings.text.ready = false; db.a = []; await open(); youtube();
  const beforeUnready = imports().length; await submit();
  check(imports().length === beforeUnready && el('s1-ingest-note').textContent.includes('文本通道尚未就绪'), 'Unready text cannot submit');
  settings.text.ready = true; el('s1-channel-refresh').click(); await settle();
  check(el('s1-channel-disclosure').textContent.includes('text-fixture（已配置）'), 'Refresh must update configured state');
  receipt = { lec_id: 'refreshed', status: 'queued' }; await submit();
  check(imports().length === beforeUnready + 1, 'Refreshing ready config must allow import');
  checks.push('text readiness + refresh retry');
  c.close();
  return checks;
}

async function main() {
  const executable = process.env.STUDYONE_TEST_BROWSER || [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].find(file => fs.existsSync(file));
  assert(executable, 'Install Edge/Chrome/Chromium or set STUDYONE_TEST_BROWSER; this test requires an actual DOM.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'studyone-receipt-'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body></body></html>');
  });
  let browser, shuttingDown = false, browserErrors = '';
  const pending = new Map();
  let sequence = 0, buffer = '', sessionId;
  const errors = [];
  const timeout = setTimeout(() => { for (const entry of pending.values()) entry.reject(new Error('Browser test timed out')); browser?.kill(); }, 45000);
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check',
      // Hosted Linux CI may prohibit user namespaces; only synthetic local content is loaded.
      ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []),
      '--disable-background-networking', '--disable-sync', '--disable-extensions', '--disable-gpu',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${profile}`,
      '--remote-debugging-pipe', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    const rejectAll = error => { for (const entry of pending.values()) entry.reject(error); pending.clear(); };
    browser.on('error', rejectAll);
    browser.stderr.setEncoding('utf8').on('data', chunk => { browserErrors = (browserErrors + chunk).slice(-3000); });
    browser.on('exit', code => { if (!shuttingDown) rejectAll(new Error(`Browser exited (${code}): ${browserErrors}`)); });
    for (const pipe of [browser.stdio[3], browser.stdio[4]]) {
      pipe.on('error', error => { if (!shuttingDown) rejectAll(new Error(`Browser pipe ${error.code}: ${browserErrors}`)); });
    }
    browser.stdio[4].setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      const messages = buffer.split('\0'); buffer = messages.pop();
      for (const encoded of messages) {
        const message = JSON.parse(encoded);
        if (message.id) {
          const entry = pending.get(message.id); pending.delete(message.id);
          if (message.error) entry?.reject(new Error(JSON.stringify(message.error))); else entry?.resolve(message.result);
        } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence; pending.set(id, { resolve, reject });
      browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
    const target = await send('Target.createTarget', { url: 'about:blank' });
    sessionId = (await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    // Wait for the local origin before evaluating the controller (localStorage is used).
    for (let i = 0; i < 100; i++) {
      const state = await send('Runtime.evaluate', { expression: "location.hostname === '127.0.0.1' && document.readyState === 'complete'", returnByValue: true });
      if (state.result.value) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const source = fs.readFileSync(path.resolve(__dirname, '../web/studyone-course-ingest.js'), 'utf8');
    const loaded = await send('Runtime.evaluate', { expression: source });
    assert(!loaded.exceptionDetails, JSON.stringify(loaded.exceptionDetails));
    const result = await send('Runtime.evaluate', { expression: `(${scenarios.toString()})()`, awaitPromise: true, returnByValue: true });
    assert(!result.exceptionDetails, result.exceptionDetails?.exception?.description || JSON.stringify(result.exceptionDetails));
    assert.deepEqual(errors, [], 'No unhandled browser errors');
    assert(result.result.value.length >= 12);
    for (const check of result.result.value) console.log(`PASS ${check}`);
    console.log(`PASS ${result.result.value.length} actual DOM receipt scenarios`);
  } finally {
    shuttingDown = true;
    clearTimeout(timeout);
    if (browser && browser.exitCode === null) {
      const exited = new Promise(resolve => browser.once('exit', resolve));
      browser.kill(); await exited;
    }
    await new Promise(resolve => server.close(resolve));
    // Only the temporary browser profile created by this test is removed.
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
