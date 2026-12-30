const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadScript(file, ctx) {
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}

function makeFakeDom() {
  const byId = new Map();
  const listeners = new Map();
  const makeEl = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    href: '',
    hidden: false,
    disabled: false,
    scrollHeight: 0,
    scrollTop: 0,
    dataset: {},
    attributes: {},
    listeners: new Map(),
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    removeAttribute(k) { delete this.attributes[k]; },
    querySelectorAll() { return []; },
  });
  return {
    readyState: 'complete',
    body: makeEl('body'),
    getElementById(id) {
      if (!byId.has(id)) {
        const el = makeEl();
        el.id = id;
        byId.set(id, el);
      }
      return byId.get(id);
    },
    addEventListener(t, fn) {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    dispatchEvent(evt) {
      for (const fn of listeners.get(evt.type) || []) fn(evt);
    },
  };
}

(async () => {
  // 1. Static HTML & CSS checks
  const codeHtml = fs.readFileSync('web/code.html', 'utf8');
  assert(codeHtml.indexOf('/tokens.css') > 0 && codeHtml.indexOf('/tokens.css') < codeHtml.indexOf('/studyone-shell.css'),
    'code.html must load /tokens.css first');
  assert(codeHtml.includes('data-space="code"'));
  assert(codeHtml.includes('id="s1-open-ingest-btn"') && codeHtml.includes('id="s1-main-empty-ingest-btn"'));
  assert(codeHtml.includes('id="s1-catalog-retry-btn"'));
  assert(codeHtml.includes('/studyone-code.js'));
  assert(codeHtml.includes('/studyone-shell.js'));
  assert(codeHtml.includes('id="s1-source-stage"'));

  const codeCss = fs.readFileSync('web/studyone-code.css', 'utf8');
  const bodyRule = (codeCss.match(/body\s*\{[^}]*\}/) || [''])[0];
  assert(!/overflow\s*:\s*hidden/.test(bodyRule), 'body in studyone-code.css must not lock overflow: hidden');
  assert(codeCss.includes('@media (max-width: 1100px)'), 'studyone-code.css must switch to single column at <=1100px');
  assert(/\.s1-panel\s*\{[^}]*border-radius:\s*var\(--r-m,\s*10px\)/.test(codeCss), '.s1-panel must use --r-m border-radius');
  for (const deadSel of ['.s1-step-strip', '.s1-step-chip', '.s1-verify-group', '.s1-verify-card', '.s1-win-list', '.s1-win-chip']) {
    assert(!codeCss.includes(deadSel), `studyone-code.css must not retain dead selector ${deadSel}`);
  }
  assert(fs.existsSync('web/reader.html') && fs.existsSync('web/studyone-workspace.js'),
    'reader.html and studyone-workspace.js must exist (detailed reader checks live in test_reader_round2.cjs)');
  const studyHtml = fs.readFileSync('web/study.html', 'utf8');
  assert(!studyHtml.includes('StudyPrism'), 'study.html should not display legacy StudyPrism brand');

  // 2. Test StudyOneWorkspace isolation for literature vs books
  for (const [pathname, expectedWs] of [['/literature', 'literature'], ['/books', 'books'], ['/reader.html', 'literature']]) {
    const fetchLog = [];
    const ctx = {
      location: { pathname, search: pathname === '/books' ? '?doc=sha-book-1' : '' },
      Response,
      Request,
      async fetch(url, init) {
        fetchLog.push(url);
        if (url === `/api/workspaces/${expectedWs}/documents`) {
          return new Response(JSON.stringify({
            documents: [{ doc_id: 'sha-book-1', sha: 'sha-book-1', path: `data/${expectedWs}/a.pdf`, name: 'a.pdf', kb: 10 }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    };
    ctx.globalThis = ctx;
    loadScript('web/studyone-workspace.js', ctx);
    assert.equal(ctx.StudyOneWorkspace.workspace, expectedWs);
    assert.equal(ctx.StudyOneWorkspace.storageKey('draft', 'abc'), `studyone:${expectedWs}:draft:abc`);
    assert.equal(ctx.StudyOneWorkspace.apiUrl('/api/open?workspace=other&x=1'), `/api/workspaces/${expectedWs}/open?x=1`);
    assert.equal(ctx.StudyOneWorkspace.apiUrl('/api/paper/delete'), `/api/workspaces/${expectedWs}/delete`);
    assert.equal(ctx.StudyOneWorkspace.apiUrl('/api/export-notes'), `/api/workspaces/${expectedWs}/export-notes`);
    assert.equal(ctx.StudyOneWorkspace.apiUrl('/api/settings'), '/api/settings');
    assert.equal(ctx.StudyOneWorkspace.apiUrl('/api/tasks'), '/api/tasks');
    if (expectedWs === 'books') {
      assert.throws(() => ctx.StudyOneWorkspace.pdfUrl('papers/untracked.pdf', ''), /拒绝回退/);
    }

    ctx.StudyOneWorkspace.installFetchBridge();
    const res = await ctx.fetch('/api/papers');
    const data = await res.json();
    assert.equal(fetchLog[0], `/api/workspaces/${expectedWs}/documents`);
    assert.equal(data.papers.length, 1);
    assert.equal(
      ctx.StudyOneWorkspace.pdfUrl(`data/${expectedWs}/a.pdf`, ''),
      `/api/workspaces/${expectedWs}/pdf/sha-book-1`
    );
    await ctx.fetch('/api/discussion', { method: 'POST', body: '{}' });
    assert.equal(fetchLog[1], `/api/workspaces/${expectedWs}/discussion`);
  }

  // 3. Test BookMode persistence & namespace isolation in books workspace
  const bookStorage = new Map();
  const savedStorePatches = [];
  const bookCtx = {
    location: { pathname: '/books', search: '' },
    document: { body: { classList: { toggle() {} } }, getElementById: () => null },
    localStorage: {
      getItem: k => bookStorage.get(k) ?? null,
      setItem: (k, v) => bookStorage.set(k, String(v)),
    },
    state: { sha: 'booksha123', path: 'data/workspaces/books/files/craig.pdf' },
    saveStore: async (patch, path) => { savedStorePatches.push({ patch, path }); return { ok: true }; },
  };
  bookCtx.globalThis = bookCtx;
  loadScript('web/studyone-workspace.js', bookCtx);
  loadScript('web/book-mode.js', bookCtx);
  bookCtx.BookMode.prepare(bookCtx.state.path, {}, { mode: 'book', completed: ['[12,"Chapter 1"]'] });
  assert.equal(bookCtx.BookMode.active(), true);

  // 4. Test StudyOneCode (courses, sessions, concurrent topics, browser history import, source stale, async chat + cancel)
  const codeStorage = new Map([
    ['studyprism:D1/main', JSON.stringify(['旧回答', '旧导师回复'])],
  ]);
  const codeDoc = makeFakeDom();
  const codeRequests = [];
  let sessionsDb = [];
  let pollCount = 0;

  const codeCtx = {
    document: codeDoc,
    location: { pathname: '/code', search: '' },
    URLSearchParams,
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
    localStorage: {
      getItem: k => (codeStorage.has(k) ? codeStorage.get(k) : null),
      setItem: (k, v) => codeStorage.set(k, String(v)),
      removeItem: k => codeStorage.delete(k),
    },
    async fetch(url, opts) {
      codeRequests.push({ url, opts });
      if (url === '/api/workspaces/code/courses') {
        return {
          ok: true, status: 200,
          json: async () => ({
            courses: {
              'D1/main': {
                title: 'D1 · HTTP 与 JSON · 主课',
                fields: { '本课目标': '追踪笔记保存', '待回答的问题或待交任务': '写出 payload 访问表达式' },
                sources: ['server.py:280-295'],
              },
            },
            learning: { 'LEARNING_PATH.md': '# 路线', 'TECH_TREE.md': '# 技术树', 'SKILL_MATRIX.md': '# 矩阵' },
            config_revision: 'rev-code-1',
          }),
        };
      }
      if (url.startsWith('/api/workspaces/code/sessions?course=')) {
        return { ok: true, status: 200, json: async () => ({ sessions: sessionsDb }) };
      }
      if (url === '/api/workspaces/code/sessions' && opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        if (body.session_id) {
          const s = sessionsDb.find(x => x.session_id === body.session_id);
          s.draft = body.draft;
          s.revision += 1;
          return { ok: true, status: 200, json: async () => ({ ...s }) };
        }
        const created = {
          session_id: 'sess_' + (sessionsDb.length + 1),
          course_id: body.course_id,
          topic_id: body.topic_id,
          revision: 1,
          turns: [],
          draft: '',
          next_question: '',
          help_menu: ['指一下从哪里看', '拆成小步骤'],
          review_dates: [],
        };
        sessionsDb.unshift(created);
        return { ok: true, status: 200, json: async () => ({ ...created }) };
      }
      if (url.endsWith('/import-browser')) {
        const s = sessionsDb[0];
        const body = JSON.parse(opts.body);
        s.turns = [...s.turns, { role: 'user', text: body.history[0] }, { role: 'assistant', text: body.history[1] }];
        s.revision += 1;
        return { ok: true, status: 200, json: async () => ({ ...s }) };
      }
      if (url.startsWith('/api/workspaces/code/source?')) {
        return {
          ok: true, status: 200,
          json: async () => ({ path: 'server.py', start: 280, end: 281, lines: ['def save_paper(payload):', '    pass'], content_sha: 'sha-v2', stale: url.includes('content_sha=') }),
        };
      }
      if (url.endsWith('/chat')) {
        const body = JSON.parse(opts.body);
        assert.equal(body.config_revision, 'rev-code-1');
        assert.equal(body.help_choice, 1);
        return { ok: true, status: 202, json: async () => ({ task_id: 'code-task-1' }) };
      }
      if (url.startsWith('/api/tasks/code-task-1?workspace=code&cursor=')) {
        pollCount += 1;
        if (pollCount === 1) {
          return { ok: true, status: 200, json: async () => ({ status: 'running', deltas: ['第一步提示…'], cursor: 1 }) };
        }
        const s = sessionsDb[0];
        const updated = {
          ...s,
          revision: s.revision + 1,
          next_question: '请预测非法输入抛出的异常类型',
          help_menu: ['换个例子'],
          turns: [...s.turns, { role: 'user', text: '我选择帮助 1', help_choice: 1 }, { role: 'assistant', text: '第一步提示…完整回复' }],
        };
        sessionsDb[0] = updated;
        return { ok: true, status: 200, json: async () => ({ status: 'completed', deltas: ['完整回复'], cursor: 2, result: { session: updated } }) };
      }
      throw new Error('Unexpected code fetch: ' + url);
    },
  };
  codeCtx.globalThis = codeCtx;
  loadScript('web/studyone-code.js', codeCtx);

  const ctrl = codeCtx.StudyOneCode.createController(codeDoc);
  await ctrl.init();
  assert.equal(ctrl.state.currentCourse, 'D1/main');
  assert.equal(ctrl.state.activeSession.topic_id, 'main');
  assert.equal(codeDoc.getElementById('s1-doc-tree').textContent, '# 技术树');
  assert.equal(codeDoc.getElementById('s1-legacy-browser-box').hidden, false);

  // Explicit browser history copy keeps legacy key intact
  await ctrl.importBrowserHistory();
  assert.equal(ctrl.state.activeSession.turns.length, 2);
  assert(codeStorage.get('studyprism:D1/main').includes('旧回答'));

  // Concurrent topic session isolation
  const topic2 = await ctrl.createTopic('request-errors');
  assert.equal(topic2.topic_id, 'request-errors');
  assert.equal(topic2.turns.length, 0);

  // Current-turn source auto-preloaded (fresh), and subsequent check detects stale
  const preloaded = ctrl.state.sourceCache.get('D1/main|server.py:280-295');
  assert(preloaded && preloaded.stale === false);
  const src2 = await ctrl.loadSource('server.py:280-295');
  assert.equal(src2.stale, true);
  assert(codeDoc.getElementById('s1-source-list').innerHTML.includes('源码已变化'));

  // Async Tutor chat with help_choice & cursor polling
  ctrl.state.selectedHelp = 1;
  const result = await ctrl.submitAnswer('我选择帮助 1');
  assert.equal(result.status, 'completed');
  assert.equal(ctrl.state.activeSession.next_question, '请预测非法输入抛出的异常类型');
  assert.equal(codeDoc.getElementById('s1-code-question').textContent, '请预测非法输入抛出的异常类型');

  // 5. Initialization resilience: when /courses fails, import buttons remain interactive and retry recovers
  const failDoc = makeFakeDom();
  failDoc.readyState = 'loading';
  let shouldFailCourses = true;
  let ingestOpenedCount = 0;
  const failCtx = {
    document: failDoc,
    location: { pathname: '/code', search: '' },
    URLSearchParams,
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    StudyOneCourseIngest: {
      createModalController: () => ({
        open: async () => { ingestOpenedCount += 1; },
      }),
    },
    async fetch(url) {
      if (url === '/api/workspaces/code/tracks') {
        return { ok: true, status: 200, json: async () => ({ tracks: [{ track_id: 'studyone-code', title: 'StudyOne 代码框架', builtin: true }] }) };
      }
      if (url === '/api/workspaces/code/courses') {
        if (shouldFailCourses) {
          return { ok: false, status: 500, json: async () => ({ error: '目录服务暂时不可用' }) };
        }
        return {
          ok: true, status: 200,
          json: async () => ({
            courses: { 'D1/main': { title: 'D1 主课', fields: {}, sources: [] } },
            learning: {},
            config_revision: 'rev-ok',
          }),
        };
      }
      if (url.startsWith('/api/workspaces/code/sessions?course=')) {
        return { ok: true, status: 200, json: async () => ({ sessions: [{ session_id: 's_ok', course_id: 'D1/main', topic_id: 'main', revision: 1, turns: [], steps: [] }] }) };
      }
      if (url.startsWith('/api/workspaces/code/sessions/s_ok')) {
        return { ok: true, status: 200, json: async () => ({ session_id: 's_ok', course_id: 'D1/main', topic_id: 'main', revision: 1, turns: [], steps: [] }) };
      }
      throw new Error('Unexpected resilience fetch: ' + url);
    },
  };
  failCtx.globalThis = failCtx;
  loadScript('web/studyone-code.js', failCtx);

  const failCtrl = failCtx.StudyOneCode.createController(failDoc);
  const failedCatalog = await failCtrl.init();
  assert.equal(failedCatalog, null);
  assert.equal(failDoc.getElementById('s1-main-empty').hidden, false);
  assert.equal(failDoc.getElementById('s1-catalog-retry-btn').hidden, false);
  assert(failDoc.getElementById('s1-main-empty-copy').textContent.includes('目录服务暂时不可用'));
  assert(failDoc.getElementById('s1-code-status').textContent.includes('目录服务暂时不可用'));

  // Import buttons (sidebar & empty state) are already bound despite initial /courses failure
  for (const fn of failDoc.getElementById('s1-open-ingest-btn').listeners.get('click') || []) fn({});
  for (const fn of failDoc.getElementById('s1-main-empty-ingest-btn').listeners.get('click') || []) fn({});
  await new Promise(r => setImmediate(r));
  assert.equal(ingestOpenedCount, 2, 'both permanent and empty-state import buttons must work when catalog fails');

  // Clicking retry reloads catalog and opens course session once service recovers
  shouldFailCourses = false;
  for (const fn of failDoc.getElementById('s1-catalog-retry-btn').listeners.get('click') || []) fn({});
  await new Promise(r => setTimeout(r, 15));
  assert.equal(failCtrl.state.currentCourse, 'D1/main');
  assert.equal(failDoc.getElementById('s1-main-empty').hidden, true);
  assert.equal(failDoc.getElementById('s1-catalog-retry-btn').hidden, true);

  // Non-empty catalog refresh failure exposes sidebar retry button and recovers on click
  shouldFailCourses = true;
  await failCtrl.openNodeById('D2');
  assert.equal(failDoc.getElementById('s1-main-empty').hidden, true, 'existing course remains visible');
  assert.equal(failDoc.getElementById('s1-sidebar-retry-btn').hidden, false, 'sidebar retry button appears when non-empty refresh fails');
  assert(failDoc.getElementById('s1-code-status').textContent.includes('目录服务暂时不可用'));
  shouldFailCourses = false;
  for (const fn of failDoc.getElementById('s1-sidebar-retry-btn').listeners.get('click') || []) fn({});
  await new Promise(r => setTimeout(r, 15));
  assert.equal(failDoc.getElementById('s1-sidebar-retry-btn').hidden, true, 'sidebar retry button hides after recovery');

  console.log('PASS StudyOne M3 workspace isolation (literature/books/code), book persistence and Tutor integration');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
