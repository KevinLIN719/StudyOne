const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const session = (id = 'a', revision = 1) => ({ session_id: id, course_id: `${id}/main`, revision, steps: [], turns: [], draft: '' });
function el() {
  const handlers = {};
  return { value: '', innerHTML: '', textContent: '', dataset: {}, hidden: false,
    classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, focus() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    addEventListener(k, fn) { handlers[k] = fn; }, fire(k) { handlers[k]?.({ target: this }); } };
}
function harness(route = () => ({}), search = '') {
  const elements = new Map(['s1-answer', 's1-chat-stat', 's1-stream-preview', 's1-media-stage'].map(k => [k, el()]));
  const doc = { getElementById: k => elements.get(k) || null, addEventListener() {} };
  const requests = [], timers = new Map(), renders = [], opens = [];
  let ingest, timerId = 0;
  const storage = new Map();
  const ctx = { URLSearchParams, console, location: { search },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; }, clearTimeout: id => timers.delete(id),
    StudyOneMediaStage: { createStageController: () => ({ render: (_, c) => renders.push(c), destroy() {} }) },
    StudyOneCourseIngest: { createModalController: (_, cb) => { ingest = cb; return { open: o => opens.push(o) }; } },
    fetch: async (url, options = {}) => {
      const req = { url, body: options.body ? JSON.parse(options.body) : null, method: options.method || 'GET' };
      requests.push(req);
      const value = await route(req);
      return { ok: !value?.errorStatus, status: value?.errorStatus || 200, json: async () => value };
    },
  };
  vm.runInNewContext(fs.readFileSync('web/studyone-code.js', 'utf8'), ctx);
  const c = ctx.StudyOneCode.createController(doc);
  c.state.currentCourse = 'a/main'; c.state.courses = { 'a/main': {} };
  c.state.activeSession = session(); c.state.sessions = [c.state.activeSession];
  return { c, ctx, elements, requests, timers, renders, opens, storage, ingest,
    input: elements.get('s1-answer'), runTimers: async ms => {
      for (const [id, t] of [...timers]) if (t.ms === ms) { timers.delete(id); t.fn(); }
      await tick();
    } };
}

test('submit waits for in-flight draft revision; new typing survives delayed reply and autosaves afterwards', async () => {
  const save = deferred(), reply = deferred(); let revision = 1;
  const h = harness(async r => {
    if (r.url.includes('/chat')) { assert.equal(r.body.revision, revision); return { task_id: 'task-a' }; }
    if (r.url.startsWith('/api/tasks/')) { await reply.promise; return { status: 'completed', result: { session: session('a', ++revision) } }; }
    if (r.body?.draft !== undefined) { await save.promise; assert.equal(r.body.revision, revision); return session('a', ++revision); }
    if (r.url.includes('/courses')) return { courses: {} };
    return {};
  });
  h.input.value = 'answer'; const saving = h.c.saveDraftToServer(); await tick();
  const sending = h.c.submitAnswer(); await tick();
  assert.equal(h.requests.filter(r => r.url.includes('/chat')).length, 0, 'chat must wait for draft save');
  save.resolve(); await saving; await tick();
  h.input.value = 'next thought'; await h.c.saveDraftToServer();
  assert.equal(h.requests.filter(r => r.body?.draft !== undefined).length, 1, 'no draft writes during generation');
  reply.resolve(); await sending;
  assert.equal(h.input.value, 'next thought');
  await h.runTimers(1500);
  assert.equal(h.requests.at(-1).body?.draft, 'next thought');
  assert.equal(h.requests.at(-1).body?.revision, 3);
});

test('pending input timer cannot write during generation, including edits back to identical text', async () => {
  const reply = deferred();
  const h = harness(async r => {
    if (r.url.includes('/tracks')) return { tracks: [] };
    if (r.url.includes('/courses')) return { courses: { 'a/main': {} } };
    if (r.url.includes('/chat')) return { task_id: 't' };
    if (r.url.startsWith('/api/tasks')) { await reply.promise; return { status: 'completed', result: { session: session('a', 2) } }; }
    return { sessions: [session()] };
  });
  await h.c.init(); h.input.value = 'answer'; h.input.fire('input');
  const sending = h.c.submitAnswer(); await tick();
  h.input.value = 'edit'; h.input.fire('input'); h.input.value = 'answer'; h.input.fire('input');
  await h.runTimers(1500);
  assert.equal(h.requests.filter(r => r.body?.draft !== undefined).length, 0);
  reply.resolve(); await sending;
  assert.equal(h.input.value, 'answer', 'input edit sequence must survive even when text matches submitted value');
});

test('real revision conflict blocks chat and preserves draft', async () => {
  const h = harness(r => r.body?.draft !== undefined ? { errorStatus: 409, error: 'SessionConflict' } : { sessions: [session('a', 9)] });
  h.input.value = 'unsaved'; await h.c.saveDraftToServer(); await h.c.submitAnswer();
  assert.equal(h.requests.filter(r => r.url.includes('/chat')).length, 0);
  assert.equal(h.input.value, 'unsaved');
});

test('late course list cannot select a session or create one after newer navigation', async () => {
  for (const oldSessions of [[session('a')], []]) {
    const old = deferred();
    const h = harness(r => r.url.includes('course=a') ? old.promise : { sessions: [session('b')] });
    const a = h.c.loadCourseSessions('a/main'); await tick();
    await h.c.loadCourseSessions('b/main'); old.resolve({ sessions: oldSessions }); await a;
    assert.equal(h.c.state.activeSession.session_id, 'b');
    assert.equal(h.requests.filter(r => r.method === 'POST').length, 0);
  }
});

test('late track catalog cannot replace current track with same-named course', async () => {
  const old = deferred();
  const h = harness(r => r.url.includes('/courses') ? (r.url.includes('track=old') ? old.promise : { courses: { shared: { title: 'new' } } }) : { sessions: [{ ...session('new'), course_id: 'shared' }] });
  const a = h.c.switchTrack('old'); await tick(); await h.c.switchTrack('new');
  old.resolve({ courses: { shared: { title: 'old' } } }); await a;
  assert.equal(h.c.state.currentTrack, 'new'); assert.equal(h.c.state.courses.shared.title, 'new');
  assert.equal(h.c.state.activeSession.session_id, 'new');
});

test('poll result and finally cannot alter newer navigation; cancellation uses task original track', async () => {
  const reply = deferred();
  const h = harness(async r => {
    if (r.url.includes('/chat')) return { task_id: 'old-task' };
    if (r.url.includes('/cancel')) return {};
    if (r.url.startsWith('/api/tasks')) { await reply.promise; return { status: 'completed', deltas: ['OLD'], result: { session: session('a', 3) } }; }
    return { sessions: [session('b')] };
  });
  h.c.state.currentTrack = 'original'; h.input.value = 'answer'; const sending = h.c.submitAnswer(); await tick();
  h.c.state.currentTrack = 'other'; await h.c.loadCourseSessions('b/main'); h.input.value = 'new draft';
  await h.c.cancelActiveTask();
  assert(h.requests.find(r => r.url.includes('/cancel')).url.includes('track=original'));
  h.c.state.inFlight = true; reply.resolve(); await sending;
  assert.equal(h.input.value, 'new draft'); assert.equal(h.c.state.activeSession.session_id, 'b');
  assert.equal(h.c.state.inFlight, true, 'old finally cannot clear a newer busy state');
  assert(!h.elements.get('s1-stream-preview').innerHTML.includes('OLD'));
});

test('media loads use fixed track and discard responses after navigating away', async () => {
  const fw = deferred();
  const h = harness(r => r.url.includes('/framework?') ? fw.promise : { assets: [] });
  Object.assign(h.c.state, { currentTrack: 'old', layoutMode: 'video', activeSession: { ...session(), lec_id: 'l', published_version: 'v' } });
  h.c.setLayoutMode('video'); await tick();
  h.c.state.currentTrack = 'new'; h.c.setLayoutMode('code'); fw.resolve({}); await tick();
  assert.equal(h.renders.length, 0);
});

test('publish invalidates assets; missing video metadata triggers refetch', async () => {
  const h = harness(r => {
    if (r.url.endsWith('/assets')) return { assets: [{ asset_id: 'yt', source_type: 'youtube', youtube: { video_id: 'id' } }] };
    if (r.url.includes('/courses')) return { courses: { 'a/main': { video_asset_id: 'yt' } } };
    if (r.url.includes('/sessions')) return { sessions: [session()] };
    return {};
  });
  h.c.state.trackAssets.set('track', [{ asset_id: 'local', source_type: 'upload' }]);
  await h.ingest.onPublished('track'); await tick();
  assert(h.requests.some(r => r.url.endsWith('/assets')));
  assert.equal(h.renders.at(-1)?.videoAsset?.source_type, 'youtube');
  h.c.state.trackAssets.set('track', []); h.c.setLayoutMode('video'); await tick();
  assert.equal(h.renders.at(-1)?.videoAsset?.asset_id, 'yt');
});

test('player waits for source metadata and remounts when same asset metadata arrives or changes', () => {
  const mounts = [], stageHost = el(), video = el();
  stageHost.querySelector = s => s === '[data-video-col]' ? video : s === '[data-stage-top]' ? {} : null;
  const player = type => () => ({ mount: () => mounts.push(type), destroy() {}, setAutoPause() {}, setChapters() {} });
  const ctx = { StudyOnePlayer: { createLocalVideoPlayer: player('local'), createYouTubePlayer: player('youtube') } };
  vm.runInNewContext(fs.readFileSync('web/studyone-media-stage.js', 'utf8'), ctx);
  const stage = ctx.StudyOneMediaStage.createStageController({});
  const base = { trackId: 't', course: { video_asset_id: 'same', steps: [] }, session: session() };
  stage.render(stageHost, base); assert.deepEqual(mounts, []);
  stage.render(stageHost, { ...base, videoAsset: { asset_id: 'same', source_type: 'youtube', youtube: { video_id: 'x' } } });
  assert.deepEqual(mounts, ['youtube']);
  stage.render(stageHost, { ...base, videoAsset: { asset_id: 'same', source_type: 'upload' } });
  assert.deepEqual(mounts, ['youtube', 'local']);
});

test('lecture deep link selects published node and reopens import UI with lectureId', async () => {
  for (const published of [true, false]) {
    const h = harness(r => r.url.includes('/courses') ? { courses: published ? { other: {}, target: {} } : {}, skill_graph: { nodes: published ? [{ id: 'node', lec_id: 'lecture-1', course_id: 'target' }] : [] } } : { sessions: [{ ...session(), course_id: 'target' }] }, '?track=t&lecture=lecture-1');
    await h.c.init();
    if (published) assert.equal(h.c.state.currentCourse, 'target');
    assert.equal(h.opens.at(-1)?.lectureId, 'lecture-1');
  }
});

test('existing session selection records access in fixed track and ignores stale detail', async () => {
  for (const track of ['studyone-code', 'custom']) {
    const detail = deferred();
    const h = harness(r => r.url.includes('/sessions/a') ? detail.promise
      : r.url.includes('/sessions/b') ? session('b')
      : { sessions: [session(r.url.includes('course=b') ? 'b' : 'a')] });
    h.c.state.currentTrack = track;
    const opening = h.c.loadCourseSessions('a/main'); await tick();
    const get = h.requests.find(r => r.url.includes('/sessions/a'));
    assert(get, 'existing session must GET its detail to record access');
    assert.equal(new URL(get.url, 'http://local').searchParams.get('track'), track === 'custom' ? 'custom' : null);
    const newer = h.c.loadCourseSessions('b/main'); await tick();
    detail.resolve(session('a', 9)); await opening; await newer;
    assert.equal(h.c.state.currentCourse, 'b/main');
    assert.notEqual(h.c.state.activeSession?.revision, 9);
  }
});

test('old draft save cannot block submission in a new session', async () => {
  const old = deferred();
  const h = harness(r => {
    if (r.body?.draft !== undefined) return old.promise;
    if (r.url.includes('/chat')) return { task_id: 'new-task' };
    if (r.url.includes('/api/tasks')) return { status: 'completed', result: { session: session('b', 2) } };
    if (r.url.includes('/sessions/b')) return session('b');
    return { sessions: [session('b')] };
  });
  h.input.value = 'old'; const saving = h.c.saveDraftToServer(); await tick();
  await h.c.loadCourseSessions('b/main'); h.input.value = 'new';
  const sending = h.c.submitAnswer(); await tick();
  assert.equal(h.requests.filter(r => r.url.includes('/chat')).length, 1);
  old.resolve(session('a', 2)); await saving; await sending;
  assert.equal(h.c.state.activeSession.session_id, 'b');
});

test('late step and reveal responses cannot mutate same-named session in another track', async () => {
  for (const action of ['step', 'reveal']) {
    const old = deferred();
    const h = harness(r => r.method === 'POST' ? old.promise : r.url.includes('/sessions/a') ? session() : { sessions: [session()] });
    Object.assign(h.c.state, { currentTrack: 'old', activeSession: { ...session(), steps: [{ id: 's1' }, { id: 's2' }] } });
    const pending = action === 'step' ? h.c.jumpToStepIndex(1) : h.c.revealAnswer('exercise');
    await tick(); h.c.state.currentTrack = 'new'; await h.c.loadCourseSessions('a/main');
    old.resolve(action === 'step' ? session('a', 9) : { session: session('a', 9) }); await pending;
    assert.equal(h.c.state.activeSession.revision, 1);
  }
});

test('lesson start waits for draft revision and ignores its late completion after navigation', async () => {
  const save = deferred(), task = deferred();
  const h = harness(async r => {
    if (r.body?.draft !== undefined) { await save.promise; return session('a', 2); }
    if (r.url.includes('/start')) { assert.equal(r.body.revision, 2); return { task_id: 'lesson' }; }
    if (r.url.includes('/api/tasks')) { await task.promise; return { status: 'completed', result: { session: session('a', 3) } }; }
    if (r.url.includes('/sessions/b')) return session('b');
    return { sessions: [session('b')] };
  });
  h.input.value = 'draft'; const saving = h.c.saveDraftToServer();
  const starting = h.c.startLesson(); await tick();
  assert(!h.requests.some(r => r.url.includes('/start')));
  save.resolve(); await saving; await tick();
  await h.c.loadCourseSessions('b/main'); h.c.state.inFlight = true;
  task.resolve(); await starting;
  assert.equal(h.c.state.activeSession.session_id, 'b'); assert.equal(h.c.state.inFlight, true);
});

test('cancel before task acceptance is sent once using original scope', async () => {
  const accepted = deferred();
  const h = harness(r => r.url.includes('/chat') ? accepted.promise
    : r.url.includes('/cancel') ? {} : { status: 'cancelled' });
  h.c.state.currentTrack = 'original'; h.input.value = 'answer';
  const sending = h.c.submitAnswer(); await tick(); await h.c.cancelActiveTask();
  h.c.state.currentTrack = 'new'; accepted.resolve({ task_id: 'late' }); await sending;
  const cancels = h.requests.filter(r => r.url.includes('/cancel'));
  assert.equal(cancels.length, 1); assert(cancels[0].url.includes('track=original'));
});

test('asset response from before publication cannot repopulate the invalidated cache', async () => {
  const assets = deferred(); let calls = 0;
  const h = harness(r => {
    if (r.url.endsWith('/assets')) return ++calls === 1 ? assets.promise : { assets: [{ asset_id: 'v', source_type: 'youtube' }] };
    if (r.url.includes('/courses')) return { courses: { 'a/main': { video_asset_id: 'v' } } };
    if (r.url.includes('/sessions/a')) return session();
    return { sessions: [session()] };
  });
  Object.assign(h.c.state, { currentTrack: 't', courses: { 'a/main': { video_asset_id: 'v' } } });
  h.c.setLayoutMode('video'); await tick(); await h.ingest.onPublished('t'); await tick();
  assets.resolve({ assets: [{ asset_id: 'v', source_type: 'upload' }] }); await tick();
  assert.equal(h.c.state.trackAssets.get('t')[0].source_type, 'youtube');
  assert.equal(h.renders.at(-1).videoAsset.source_type, 'youtube');
});

test('catalog retry preserves the currently selected non-first session', async () => {
  const first = session('first'), selected = {...session('selected'), course_id:'a/main'};
  const h = harness(r => {
    if (r.url.endsWith('/tracks')) return {tracks:[]};
    if (r.url.includes('/courses')) return {courses:{'a/main':{title:'A'}}};
    if (r.url.includes('/sessions/selected')) return selected;
    if (r.url.includes('/sessions')) return {sessions:[first,selected]};
    return {};
  });
  h.c.state.activeSession = selected;
  await h.c.retryCatalogLoad({applyDeepLink:false});
  assert.equal(h.c.state.activeSession.session_id, 'selected');
});

test('unpublished lecture resume opens its receipt without loading or creating an unrelated session', async () => {
  const h = harness(r => {
    if(r.url.endsWith('/tracks'))return {tracks:[{track_id:'t'}]};
    if(r.url.includes('/courses'))return {courses:{'unrelated/main':{}},skill_graph:{nodes:[]}};
    return {};
  }, '?track=t&lecture=draft-1');
  await h.c.init();
  assert.equal(h.opens.at(-1).trackId, 't');
  assert.equal(h.opens.at(-1).lectureId, 'draft-1');
  assert.equal(h.requests.filter(r=>r.url.includes('/sessions')).length,0);
  assert.equal(h.requests.filter(r=>r.method==='POST').length,0);
});

test('navigating away while the resume receipt reloads tracks prevents a late wrong-track modal', async () => {
  for(const published of [true,false]){
    const gate=deferred();let tracks=0;
    const h=harness(r=>{
      if(r.url.endsWith('/tracks'))return ++tracks===2?gate.promise:{tracks:[{track_id:'t'}]};
      if(r.url.includes('/courses'))return {courses:{target:{}},skill_graph:{nodes:published?[{lec_id:'draft-1',course_id:'target'}]:[]}};
      return {};
    },'?track=t&lecture=draft-1');
    const opening=h.c.init();await tick();
    h.c.state.currentTrack='other';h.c.state.navigationEpoch++;
    gate.resolve({tracks:[{track_id:'other'}]});await opening;
    assert.equal(h.opens.length,0);
    assert.equal(h.requests.filter(r=>r.url.includes('/sessions')).length,0);
  }
});
