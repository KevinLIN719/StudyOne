'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadScript(file, ctx) {
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const flush = async (n = 16) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function makeFakeIngestDom() {
  const byId = new Map();
  const makeEl = (tag = 'div') => {
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      innerHTML: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      dataset: {},
      classList: {
        set: new Set(),
        add(c) { this.set.add(c); },
        remove(c) { this.set.delete(c); },
        toggle(c, f) {
          const on = f === undefined ? !this.set.has(c) : Boolean(f);
          if (on) this.set.add(c);
          else this.set.delete(c);
          return on;
        },
        contains(c) { return this.set.has(c); },
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatch(type, evt = {}) {
        for (const fn of [...(listeners.get(type) || [])]) {
          fn({ target: this, currentTarget: this, ...evt });
        }
      },
      listenerCount(type) {
        return (listeners.get(type) || []).length;
      },
      appendChild() {},
      removeAttribute() {},
      pause() { this._paused = true; },
      play() { return Promise.resolve(); },
      load() { this._loaded = true; },
      querySelector(sel) {
        if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
        return byId.get(sel) || null;
      },
      querySelectorAll() { return []; },
    };
    return el;
  };
  return {
    makeEl,
    body: makeEl('body'),
    createElement: tag => makeEl(tag),
    getElementById(id) {
      if (!byId.has(id)) {
        const el = makeEl('div');
        el.id = id;
        byId.set(id, el);
      }
      return byId.get(id);
    },
    querySelector(sel) {
      if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
      return byId.get(sel) || null;
    },
    addEventListener() {},
    _registry: byId,
  };
}

(async () => {
  // =========================================================================
  // 1. studyone-course-ingest.js: cross-track batch isolation, stale video clear, publish guard & internal stage state
  // =========================================================================
  {
    const ingestSrc = fs.readFileSync('web/studyone-course-ingest.js', 'utf8');
    assert(!ingestSrc.includes('id="s1-publish-stage"'), 'hidden #s1-publish-stage input must be removed in favor of internal state');

    const dom = makeFakeIngestDom();
    const draftSlot = dom.getElementById('s1-draft-preview-slot');
    let publishConfirmBtn = null;
    draftSlot.querySelector = sel => {
      if (sel === '#s1-publish-confirm') {
        publishConfirmBtn ||= dom.makeEl('button');
        return publishConfirmBtn;
      }
      return null;
    };

    const requests = [];
    const quickGates = new Map();
    let failVideo = false;
    const noteEl = dom.getElementById('s1-ingest-note');
    const videoErrorEl = dom.getElementById('[data-slot-error="video"]');
    const pdfLinkGate = deferred();
    const publishGate = deferred();
    let gatePdfOnce = true;
    let gatePublishOnce = true;
    const publishedCallbacks = [];

    const ctx = {
      document: dom,
      URLSearchParams,
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 2,
      clearInterval() {},
      async fetch(url, opts) {
        const body = opts?.body ? JSON.parse(opts.body) : null;
        requests.push({ url, method: opts?.method || 'GET', body });

        if (url === '/api/health') {
          return { ok: true, status: 200, json: async () => ({ text: { ready: true }, vision: { ready: true } }) };
        }
        if (url.endsWith('/assets') && (!opts || !opts.method || opts.method === 'GET')) {
          return { ok: true, status: 200, json: async () => ({ assets: [] }) };
        }
        if (url.endsWith('/lectures') && (!opts || !opts.method || opts.method === 'GET')) {
          if (url.includes('/tracks/cs2312/lectures')) {
            return {
              ok: true, status: 200,
              json: async () => ({ lectures: [{ lec_id: 'lec1', title: 'Lec 1', status: 'draft_ready', draft_version: 'v1' }] }),
            };
          }
          return { ok: true, status: 200, json: async () => ({ lectures: [] }) };
        }
        if (url.endsWith('/lectures/lec1/status')) {
          return {
            ok: true, status: 200,
            json: async () => ({ lec_id: 'lec1', title: 'Lec 1', status: 'draft_ready', draft_version: 'v1', pipeline: { stage: 'complete' } }),
          };
        }
        if (url.endsWith('/lectures/lec1/framework?draft')) {
          return {
            ok: true, status: 200,
            json: async () => ({
              draft_version: 'v1',
              stage_recommendation: { stage_id: 'stage-2', stage_title: '进阶阶段' },
              nodes: [{ node_id: 'n1', title: 'OOP Intro', steps: [{ id: 's1' }], exercises: [] }],
              edges: [],
            }),
          };
        }
        if (url.endsWith('/assets/link')) {
          if (quickGates.has(body.path)) await quickGates.get(body.path).promise;
          if (failVideo && body.kind === 'video') return {ok:false,status:400,json:async()=>({error:'simulated video failure'})};
          if (gatePdfOnce && body?.kind === 'pdf') {
            gatePdfOnce = false;
            await pdfLinkGate.promise;
          }
          const tag = url.includes('/tracks/cs2312/') ? 'cs2312' : 'ee3206';
          return {
            ok: true, status: 200,
            json: async () => ({ asset_id: `${tag}_${body.kind}${body.path?.includes('race_') ? (body.path.includes('race_A') ? '_A' : '_B') : ''}`, display_name: `${body.kind}.file`, kind: body.kind }),
          };
        }
        if (url.endsWith('/confirm-framework')) {
          if (gatePublishOnce) {
            gatePublishOnce = false;
            await publishGate.promise;
          }
          return { ok: true, status: 200, json: async () => ({ release_id: 'rel1', published_version: 'pub1' }) };
        }
        throw new Error('Unexpected ingest fetch: ' + url);
      },
    };
    ctx.globalThis = ctx;
    loadScript('web/studyone-course-ingest.js', ctx);

    const ctrl = ctx.StudyOneCourseIngest.createModalController(dom, {
      onPublished: async (tid, lid) => { publishedCallbacks.push({ tid, lid }); },
    });
    const trackList = [
      { track_id: 'cs2312', title: 'CS2312', builtin: false },
      { track_id: 'ee3206', title: 'EE3206', builtin: false },
    ];

    // 1a. Switch course mid-batchLinkQuickLecture -> transcript & video MUST NOT be linked into new course ee3206
    await ctrl.open({ tracks: trackList, trackId: 'cs2312', autoLoadQuick: false });
    assert.equal(ctrl.getState().publishStageId, 'stage-2', 'recommended stage captured into internal publishStageId');
    assert(!draftSlot.innerHTML.includes('s1-publish-stage'));

    const batchPromise = ctrl.batchLinkQuickLecture({
      title: 'CS2312_Lecture01',
      pdf_path: 'D:\\CityU\\CS2312\\Lec01.pdf',
      transcript_path: 'D:\\CityU\\CS2312\\Lec01.md',
      video_path: 'D:\\CityU\\CS2312\\Lec01.mp4',
    });
    await flush();
    // Switch to ee3206 while cs2312 PDF link is still awaiting
    await ctrl.open({ tracks: trackList, trackId: 'ee3206', autoLoadQuick: false });
    pdfLinkGate.resolve();
    const abortedBatch = await batchPromise;
    assert.equal(abortedBatch, null, 'batchLinkQuickLecture must abort when track/viewEpoch changed');
    const eeLinks = requests.filter(r => r.url.includes('/tracks/ee3206/assets/link'));
    assert.equal(eeLinks.length, 0, 'CS2312 transcript/video must NEVER be posted to EE3206');
    assert.deepEqual(JSON.parse(JSON.stringify(ctrl.getState().selectedAssets)), { pdf: '', transcript: '', video: '' });

    // 1b. Two consecutive quick imports: Lecture 1 has video, Lecture 2 has NO video -> video slot must clear
    await ctrl.open({ tracks: trackList, trackId: 'ee3206', autoLoadQuick: false });
    await ctrl.batchLinkQuickLecture({
      title: 'EE3206_Lec01',
      pdf_path: 'D:\\CityU\\EE3206\\L1.pdf',
      transcript_path: 'D:\\CityU\\EE3206\\L1.md',
      video_path: 'D:\\CityU\\EE3206\\L1.mp4',
    });
    assert.equal(ctrl.getState().selectedAssets.video, 'ee3206_video');

    await ctrl.batchLinkQuickLecture({
      title: 'EE3206_Lec02_NoVideo',
      pdf_path: 'D:\\CityU\\EE3206\\L2.pdf',
      transcript_path: 'D:\\CityU\\EE3206\\L2.md',
    });
    assert.equal(ctrl.getState().selectedAssets.pdf, 'ee3206_pdf');
    assert.equal(ctrl.getState().selectedAssets.transcript, 'ee3206_transcript');
    assert.equal(ctrl.getState().selectedAssets.video, '', 'second quick lecture without video must clear stale video selection');

    // Same track, same view: the most recently clicked quick lecture owns selection and messages.
    for (const failOld of [false, true]) {
      const slow = deferred(); quickGates.set('race_A.pdf', slow);
      const oldBatch = ctrl.batchLinkQuickLecture({title:'Old A',pdf_path:'race_A.pdf'});
      await flush();
      await ctrl.batchLinkQuickLecture({title:'Latest B',pdf_path:'race_B.pdf'});
      assert.equal(ctrl.getState().formDraft.title, 'Latest B');
      if (failOld) slow.reject(new Error('old failure')); else slow.resolve();
      assert.equal(await oldBatch, null);
      assert.equal(ctrl.getState().selectedAssets.pdf, 'ee3206_pdf_B');
      assert.equal(ctrl.getState().formDraft.title, 'Latest B');
      assert(!noteEl.textContent.includes('old failure'));
      quickGates.clear();
    }
    failVideo = true;
    await ctrl.batchLinkQuickLecture({title:'Video failed',pdf_path:'ok.pdf',video_path:'bad.mp4'});
    assert.equal(ctrl.getState().selectedAssets.video, '');
    assert(noteEl.textContent.includes('录像关联失败'));
    assert.equal(noteEl.className, 's1-status-bad');
    assert.equal(videoErrorEl.hidden, false);
    assert(videoErrorEl.textContent.includes('simulated video failure'));
    failVideo = false;

    // 1c. Publish framework race: switching track while confirm-framework is in flight must not hijack new track
    await ctrl.open({ tracks: trackList, trackId: 'cs2312', autoLoadQuick: false });
    publishConfirmBtn.dispatch('click');
    await flush();
    const confirmReq = requests.find(r => r.url.endsWith('/confirm-framework'));
    assert(confirmReq && confirmReq.url.includes('/tracks/cs2312/lectures/lec1/confirm-framework'));
    assert.equal(confirmReq.body.stage_id, 'stage-2', 'internal publishStageId submitted to confirm-framework');

    // Switch track to ee3206 before confirm-framework returns
    await ctrl.open({ tracks: trackList, trackId: 'ee3206', autoLoadQuick: false });
    publishGate.resolve();
    await flush();
    assert.equal(publishedCallbacks.length, 0, 'stale publish response must not invoke onPublished to yank user out of ee3206');
    assert.equal(ctrl.getState().trackId, 'ee3206');
  }

  // =========================================================================
  // 2. studyone-player.js: YouTube mountEpoch stops post-destroy poll leak; local video unbinds all listeners
  // =========================================================================
  {
    const dom = makeFakeIngestDom();
    const activeIntervals = new Set();
    let nextIntervalId = 100;
    let capturedYtEvents = null;
    let ytConstructCount = 0;

    const playerCtx = {
      URL,
      console,
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: (fn) => {
        const id = ++nextIntervalId;
        activeIntervals.add({ id, fn });
        return id;
      },
      clearInterval: (id) => {
        for (const item of [...activeIntervals]) {
          if (item.id === id) activeIntervals.delete(item);
        }
      },
      YT: {
        PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
        Player: function MockYTPlayer(_id, cfg) {
          ytConstructCount += 1;
          capturedYtEvents = cfg?.events || null;
          this.destroy = () => {};
          this.getCurrentTime = () => 10;
        },
      },
    };
    playerCtx.globalThis = playerCtx;
    loadScript('web/studyone-player.js', playerCtx);

    // 2a. Local video player binds 6 media listeners on mount and removes all 6 on destroy
    const videoEl = dom.makeEl('video');
    const localHost = dom.makeEl('div');
    localHost.querySelector = sel => (sel === '.s1-video-el' ? videoEl : dom.makeEl('div'));
    const localPlayer = playerCtx.StudyOnePlayer.createLocalVideoPlayer({});
    const localStates = [];
    localPlayer.onStateChange(s => localStates.push(s));
    localPlayer.mount(localHost, { streamUrl: '/stream.mp4', duration_s: 120 });

    const mediaEvents = ['loadedmetadata', 'play', 'pause', 'seeking', 'timeupdate', 'error'];
    for (const ev of mediaEvents) {
      assert.equal(videoEl.listenerCount(ev), 1, `expected ${ev} listener bound on mount`);
    }
    videoEl.dispatch('play');
    assert.deepEqual(localStates, ['playing']);

    localPlayer.destroy();
    for (const ev of mediaEvents) {
      assert.equal(videoEl.listenerCount(ev), 0, `expected ${ev} listener removed via removeEventListener on destroy`);
    }
    videoEl.dispatch('play');
    assert.deepEqual(localStates, ['playing'], 'no state events emitted after destroy');

    // 2b. YouTube player ignores late PLAYING event after destroy (never restarts polling interval)
    const ytHost = dom.makeEl('div');
    const iframeStub = dom.makeEl('iframe');
    ytHost.querySelector = sel => (sel.startsWith('#s1-yt-frame-') ? iframeStub : dom.makeEl('div'));
    const ytPlayer = playerCtx.StudyOnePlayer.createYouTubePlayer({});
    const ytStates = [];
    ytPlayer.onStateChange(s => ytStates.push(s));
    ytPlayer.mount(ytHost, { video_id: 'dQw4w9WgXcQ', title: 'Test' });
    await flush();
    assert.equal(ytConstructCount, 1);
    assert(capturedYtEvents && typeof capturedYtEvents.onStateChange === 'function');

    capturedYtEvents.onStateChange({ data: 1 }); // PLAYING
    assert.equal(activeIntervals.size, 1, 'playing starts poll interval');

    ytPlayer.destroy();
    assert.equal(activeIntervals.size, 0, 'destroy clears active poll interval');

    // Late postMessage PLAYING event arriving after destroy MUST NOT restart poll or emit 'playing'
    const statesBeforeLate = ytStates.length;
    capturedYtEvents.onStateChange({ data: 1 });
    assert.equal(activeIntervals.size, 0, 'late PLAYING event after destroy must NOT restart poll interval');
    assert.equal(ytStates.length, statesBeforeLate, 'late event after destroy must NOT emit state');
  }

  // =========================================================================
  // 3. reading-notebook.js + reader-discussion.js: unified filtering/grouping & single-owner updateAskScope
  // =========================================================================
  {
    const nbSrc = fs.readFileSync('web/reading-notebook.js', 'utf8');
    const discSrc = fs.readFileSync('web/reader-discussion.js', 'utf8');

    assert(!nbSrc.includes('取消选段'), 'reading-notebook.js must not keep obsolete duplicate updateAskScope DOM rendering');
    assert(!nbSrc.includes('renderedGroups'), 'reading-notebook.js must use single-pass groupNotebookItems instead of two-pass renderedGroups');
    assert(discSrc.includes('globalThis.updateAskScope = function updateAskScope()'), 'reader-discussion.js must be canonical owner of updateAskScope');

    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(nbSrc.slice(0, nbSrc.indexOf('function resetNotebook()')), ctx);

    // Calling fallback updateAskScope before reader-discussion.js loads is a safe no-op
    assert.equal(typeof ctx.updateAskScope, 'function');
    assert.doesNotThrow(() => ctx.updateAskScope());

    // Verify single-pass groupNotebookItems groups multi-turn discussions in order
    const grouped = ctx.groupNotebookItems([
      { kind: '个人批注', page: 1, record: { id: 'n1' } },
      { kind: '讨论', page: 2, record: { id: 'q1', discussion_id: 'd1', q: 'First?' } },
      { kind: '书签', page: 3, record: { id: 'b1' } },
      { kind: '讨论', page: 4, record: { id: 'q2', discussion_id: 'd1', q: 'Follow up?' } },
    ]);
    assert.equal(grouped.length, 3);
    assert.equal(grouped[0].type, 'entry');
    assert.equal(grouped[1].type, 'discussion');
    assert.equal(grouped[1].turns.length, 2);
    assert.equal(grouped[2].type, 'entry');
  }

  // =========================================================================
  // 4. paper-compare.js: dialog close / re-submit request epoch & target paper jump validation
  // =========================================================================
  {
    class CmpEl {
      constructor(tag) { this.tag = tag; this.children = []; this.style = {}; this.hidden = false; this.open = false; this.listeners = {}; }
      append(...items) { this.children.push(...items); }
      appendChild(item) { this.append(item); return item; }
      prepend(item) { this.children.unshift(item); }
      replaceChildren(...items) { this.children = items; }
      setAttribute() {}
      showModal() { this.open = true; }
      close() { this.open = false; for (const fn of this.listeners.close || []) fn(); }
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
      querySelectorAll(selector) {
        return allNodes(this).filter(e => e.tag === 'input' && (selector !== 'input:checked' || e.checked));
      }
    }
    const allNodes = el => el.children.flatMap(c => (c instanceof CmpEl ? [c, ...allNodes(c)] : []));

    const body = new CmpEl('body');
    const menu = new CmpEl('menu');
    const pick = {
      value: 'a.pdf',
      options: [
        { value: 'a.pdf', textContent: 'a.pdf' },
        { value: 'b.pdf', textContent: 'b.pdf' },
      ],
    };
    const state = { path: 'a.pdf', doc: {}, annoToken: 1, paras: [{ page: 1, text: 'Para A' }] };
    const pendingReqs = [];
    const abortedCount = { count: 0 };
    const jumps = [];
    let runBehavior = async () => {
      // Simulate failed open: state.path stays 'a.pdf' and state.doc becomes null
      state.doc = null;
    };

    const cmpCtx = {
      document: { body, createElement: t => new CmpEl(t), createTextNode: t => ({ textContent: t }) },
      state,
      AbortController: class {
        constructor() { this.signal = { aborted: false }; }
        abort() { this.signal.aborted = true; abortedCount.count += 1; }
      },
      $: sel => (sel === '#pick' ? pick : menu),
      fetch: (_url, opts) => {
        const d = deferred();
        pendingReqs.push({ body: JSON.parse(opts.body), signal: opts.signal, deferred: d });
        return d.promise;
      },
      run: () => runBehavior(),
      revealPara: async idx => jumps.push(['para', idx]),
      gotoPage: page => jumps.push(['page', page]),
    };
    vm.createContext(cmpCtx);
    vm.runInContext(fs.readFileSync('web/paper-compare.js', 'utf8'), cmpCtx);

    // 4a. Closing dialog while compare request is in flight aborts request and ignores late resolution
    menu.children[0].onclick();
    const dialog = body.children[0];
    const inputs = dialog.querySelectorAll('input');
    inputs[1].checked = true;
    const goBtn = allNodes(dialog).find(e => e.textContent === '开始对照');
    const closeBtn = allNodes(dialog).find(e => e.textContent === '← 返回单篇论文');

    const firstLoad = goBtn.onclick();
    assert.equal(pendingReqs.length, 1);
    closeBtn.onclick();
    assert.equal(abortedCount.count, 1, 'closing compare dialog must abort in-flight compare request');

    const sampleComparePayload = noteText => ({
      ok: true,
      json: async () => ({
        note: noteText,
        papers: [{ path: 'a.pdf', file: 'a.pdf' }, { path: 'b.pdf', file: 'b.pdf' }],
        rows: [{ topic: '方法', cells: [[{ idx: 0, page: 1, text: 'Para A' }], [{ idx: 0, page: 5, text: 'Para B' }]] }],
        summaries: [{ items: { '方法': { text: 'A 概括', evidence: [] } } }, { items: { '方法': { text: 'B 概括', evidence: [] } } }],
      }),
    });
    pendingReqs[0].deferred.resolve(sampleComparePayload('STALE_CLOSED_NOTE'));
    await firstLoad;
    assert(!allNodes(dialog).some(e => e.tag === 'table'), 'closed dialog must ignore late response');

    // 4b. Reopen and complete comparison, then verify jump aborts if target document failed to open or was removed
    menu.children[0].onclick();
    const inputs2 = dialog.querySelectorAll('input');
    inputs2[1].checked = true;
    const goBtn2 = allNodes(dialog).find(e => e.textContent === '开始对照');
    const secondLoad = goBtn2.onclick();
    pendingReqs[1].deferred.resolve(sampleComparePayload('FRESH_NOTE'));
    await secondLoad;

    const jumpBtns = allNodes(dialog).filter(e => e.textContent === '查看原文');
    assert.equal(jumpBtns.length, 2);

    // Jump to b.pdf when run() fails (state.path remains 'a.pdf', state.doc === null) -> must NOT jump on 'a.pdf'!
    await jumpBtns[1].onclick();
    assert.equal(jumps.length, 0, 'failed target paper switch must NOT jump on wrong open document');

    // Remove b.pdf from #pick.options -> clicking jump warns instead of switching/jumping
    state.doc = {};
    pick.options = [{ value: 'a.pdf', textContent: 'a.pdf' }];
    await jumpBtns[1].onclick();
    assert.equal(jumps.length, 0, 'missing target paper in picker must NOT jump');
    const statusNode = allNodes(dialog).find(e => e.tag === 'p');
    assert(statusNode.textContent.includes('不在当前列表中'));
  }

  console.log('PASS Round 3 frontend: course ingest cross-track isolation & video slot clear, player generation/unbind, notebook/discussion dedup & paper-compare races');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
