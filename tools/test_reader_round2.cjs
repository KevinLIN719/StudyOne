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

const flushMicrotasks = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
};

class MiniElement {
  constructor(tagName = 'div') {
    this.tagName = String(tagName).toUpperCase();
    this.id = '';
    this.className = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.type = '';
    this.dataset = {};
    this.style = {
      props: {},
      setProperty(k, v) { this.props[k] = String(v); },
      removeProperty(k) { delete this.props[k]; },
    };
    this.attributes = new Map();
    this.listeners = new Map();
    this.children = [];
    this._text = '';
    this._html = '';
    this.classList = {
      set: new Set(),
      add: (...cs) => cs.forEach(c => this.classList.set.add(c)),
      remove: (...cs) => cs.forEach(c => this.classList.set.delete(c)),
      toggle: (c, force) => {
        const next = force === undefined ? !this.classList.set.has(c) : Boolean(force);
        if (next) this.classList.set.add(c);
        else this.classList.set.delete(c);
        return next;
      },
      contains: c => this.classList.set.has(c),
    };
  }
  append(...nodes) { this.children.push(...nodes); }
  prepend(node) { this.children.unshift(node); }
  before(node) { this.insertedBefore = node; }
  replaceChildren(...nodes) { this.children = nodes; this._text = ''; }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  removeAttribute(k) { this.attributes.delete(k); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, extra = {}) {
    for (const fn of this.listeners.get(type) || []) {
      fn({ type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...extra });
    }
  }
  set textContent(v) {
    this._text = String(v ?? '');
    this._html = '';
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map(c => c.textContent || '').join('');
  }
  set innerHTML(v) {
    this._html = String(v ?? '');
    this._text = '';
  }
  get innerHTML() {
    return this._html;
  }
  find(pred) { return this.all(pred)[0] || null; }
  all(pred) {
    const out = pred(this) ? [this] : [];
    for (const c of this.children) {
      if (c && typeof c.all === 'function') out.push(...c.all(pred));
    }
    return out;
  }
}

(async () => {
  // =========================================================================
  // 1. Static audit checks: reader.html, studyone-workspace.js, study.html, tokens.css
  // =========================================================================
  const readerHtml = fs.readFileSync('web/reader.html', 'utf8');
  const workspaceJs = fs.readFileSync('web/studyone-workspace.js', 'utf8');
  const studyHtml = fs.readFileSync('web/study.html', 'utf8');
  const tokensCss = fs.readFileSync('web/tokens.css', 'utf8');

  assert(!tokensCss.includes('data-theme="dark"'), 'tokens.css must not keep unused data-theme="dark" selector');

  // reader.html loads /tokens.css before inline <style>, sets data-space on <html> (NOT <body>)
  const tokensLinkIdx = readerHtml.indexOf('href="/tokens.css"');
  const firstStyleIdx = readerHtml.indexOf('<style>');
  assert(tokensLinkIdx > 0 && tokensLinkIdx < firstStyleIdx, 'reader.html must load /tokens.css before inline <style>');
  assert(/<html[^>]+data-space="lit"/.test(readerHtml), 'reader.html <html> must declare default data-space="lit"');
  assert(!/<body[^>]+data-space=/.test(readerHtml), 'reader.html <body> must NOT set data-space (preserve reading-theme.js html inline override)');

  // reader.html inline :root removes hardcoded --accent:#b4532a and deepens --muted to #6f675a (WCAG AA >= 4.5:1)
  const rootBlock = (readerHtml.match(/:root\s*\{[^}]*\}/) || [''])[0];
  assert(!rootBlock.includes('--accent'), 'reader.html inline :root must not hardcode --accent');
  assert(rootBlock.includes('--muted: #6f675a'), 'reader.html inline :root must deepen --muted to #6f675a');

  const core = require('../web/reading-layout-core.js');
  const themeCtx = {
    ReadingLayoutCore: core,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    document: { documentElement: { style: { setProperty() {}, removeProperty() {} }, toggleAttribute() {} } },
  };
  loadScript('web/reading-theme.js', themeCtx);
  assert(themeCtx.ReadingTheme.contrast('#6f675a', '#fffdf8') >= 4.5, '--muted #6f675a must pass AA 4.5:1 on --paper #fffdf8');
  assert(themeCtx.ReadingTheme.contrast('#6f675a', '#f6f4ef') >= 4.5, '--muted #6f675a must pass AA 4.5:1 on --bg #f6f4ef');

  // reader.html removes gold #c9a227, adds Chinese serif fallbacks, removes redundant Tutor link / idle functions / empty resize listener, keeps usageAdd
  const styleBlock = readerHtml.slice(firstStyleIdx, readerHtml.indexOf('</style>', firstStyleIdx));
  assert(!styleBlock.toLowerCase().includes('#c9a227'), 'reader.html inline <style> must replace #c9a227 gold with theme tokens');
  assert(styleBlock.includes('"Source Han Serif SC"') && styleBlock.includes('"Noto Serif SC"') && styleBlock.includes('"SimSun"'),
    'reader.html must include Windows/cross-platform Chinese serif stack');
  assert(styleBlock.includes('color-mix(in srgb, var(--paper) 94%, var(--ink))'), '#tabs must use theme token color-mix');
  assert(!readerHtml.includes('href="/study.html"'), 'reader.html must remove hidden legacy Tutor link');
  assert(!workspaceJs.includes('a[href="/study.html"]'), 'studyone-workspace.js must remove redundant Tutor link hiding');
  assert(readerHtml.includes('function usageAdd(meta)'), 'reader.html must preserve usageAdd');
  for (const removedFn of ['function fmtTokens(', 'function fmtCny(', 'function usageText(']) {
    assert(!readerHtml.includes(removedFn), `reader.html must remove unused ${removedFn}`);
  }
  assert(!readerHtml.includes('window.addEventListener("resize", () => {})'), 'reader.html must remove empty resize listener');
  assert(readerHtml.includes('/studyone-workspace.js') && readerHtml.includes('StudyOneWorkspace.installFetchBridge()'));

  // study.html uses tokens.css + data-space="code", removes legacy green/beige palette, adds :focus-visible & friendly Chinese errors
  assert(studyHtml.includes('href="/tokens.css"') && /<html[^>]+data-space="code"/.test(studyHtml));
  for (const legacyColor of ['#f6f6f0', '#203731', '#206755', '#18594d', '#bb812c']) {
    assert(!studyHtml.toLowerCase().includes(legacyColor), `study.html must remove legacy color ${legacyColor}`);
  }
  assert(studyHtml.includes(':focus-visible'), 'study.html must define :focus-visible outline');
  assert(studyHtml.includes('可能消耗额度'), 'study.html must keep quota notice');

  // Verify study.html friendly Chinese error messages on HTTP 404/500
  {
    const studyScript = studyHtml.split('<script type="module">')[1].split('</script>')[0];
    const nodes = {};
    const makeNode = () => ({ value: '', textContent: '', children: [], add() {}, replaceChildren() {}, append() {} });
    const get = id => (nodes[id] ||= makeNode());
    const doc = { getElementById: get, createElement: makeNode, querySelector: get };
    const ls = { getItem: () => null, setItem() {}, removeItem() {} };
    const AsyncFn = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFn('document', 'localStorage', 'fetch', 'Option', studyScript)(
      doc, ls, async () => ({ ok: false, status: 404, json: async () => ({}) }), function () {}
    );
    assert(nodes.progress.textContent.includes('无法读取课程'), 'study.html 404 init failure must show friendly Chinese hint instead of raw status code');
    assert(!nodes.progress.textContent.includes('404'));
  }

  // =========================================================================
  // 2. studyone-workspace.js: html[data-space] sync & skip clone() on 200 OK JSON
  // =========================================================================
  for (const [pathname, expectedSpace] of [['/literature', 'lit'], ['/books', 'book']]) {
    let okCloneCount = 0;
    let errCloneCount = 0;
    const htmlEl = new MiniElement('html');
    const bodyEl = new MiniElement('body');
    const ctx = {
      location: { pathname, search: '' },
      document: {
        documentElement: htmlEl,
        body: bodyEl,
        querySelector: () => null,
        getElementById: () => null,
      },
      Response,
      Request,
      async fetch(url) {
        if (url.endsWith('/open')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            clone() { okCloneCount += 1; return { json: async () => ({ paras: [] }) }; },
            json: async () => ({ paras: [] }),
          };
        }
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          headers: { get: () => 'application/json' },
          clone() {
            errCloneCount += 1;
            return { json: async () => ({ error: '未配置密钥，点右上角「设置」填进去' }) };
          },
        };
      },
    };
    ctx.globalThis = ctx;
    loadScript('web/studyone-workspace.js', ctx);
    ctx.StudyOneWorkspace.mountWorkspaceChrome();
    assert.equal(htmlEl.dataset.space, expectedSpace, `html data-space must be ${expectedSpace} on ${pathname}`);
    assert.equal(bodyEl.dataset.space, undefined, 'body must not get data-space');

    ctx.StudyOneWorkspace.installFetchBridge();
    const okRes = await ctx.fetch('/api/open');
    assert.equal(okRes.ok, true);
    assert.equal(okCloneCount, 0, '200 OK /api/open JSON response must NOT be cloned/double-decoded');

    const errRes = await ctx.fetch('/api/discussion');
    assert.equal(errCloneCount, 1, 'non-OK error response is cloned once to normalize error copy');
    const errJson = await errRes.json();
    assert(errJson.error.includes('左上 StudyOne 菜单'));
  }

  // =========================================================================
  // 3. book-mode.js: per-book serial save queue, draft preserved on failure & reopen, retry recovery
  // =========================================================================
  {
    const storage = new Map();
    const panes = {
      sumpane: new MiniElement('div'),
      routepane: new MiniElement('div'),
      'bar-meta': new MiniElement('div'),
    };
    const saveCalls = [];
    let currentResponder = () => Promise.resolve({ ok: true });
    let activePage = 12;

    const bookCtx = {
      location: { pathname: '/books', search: '' },
      document: {
        documentElement: new MiniElement('html'),
        body: new MiniElement('body'),
        getElementById: id => (id === 'scroll' ? { getBoundingClientRect: () => ({ top: 0 }) } : panes[id] || null),
        createElement: tag => new MiniElement(tag),
        dispatchEvent() {},
        querySelector: () => null,
      },
      localStorage: {
        getItem: k => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
        removeItem: k => storage.delete(k),
      },
      CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i?.detail; } },
      state: {
        sha: 'book-a-sha',
        path: 'data/workspaces/books/files/book-a.pdf',
        doc: { numPages: 120 },
        paras: [],
      },
      gotoPage() {},
      currentReadingPage: () => activePage,
      saveStore: (patch, path) => {
        const entry = { patch: JSON.parse(JSON.stringify(patch)), path };
        saveCalls.push(entry);
        return currentResponder(entry);
      },
    };
    bookCtx.globalThis = bookCtx;
    loadScript('web/studyone-workspace.js', bookCtx);
    loadScript('web/book-mode.js', bookCtx);
    bookCtx.BookMode.init();

    const sampleParse = {
      ocr_book: true,
      book_outline: [
        { title: '第 1 章 导论', page: 12, level: 1 },
        { title: '1.1 基本概念', page: 13, level: 2 },
        { title: '第 2 章 运动学', page: 30, level: 1 },
        { title: '2.1 旋转矩阵', page: 31, level: 2 },
        { title: '第 3 章 动力学', page: 60, level: 1 },
        { title: '3.1 拉格朗日方程', page: 61, level: 2 },
      ],
      paras: [],
    };
    const ch1 = { page: 12, title: '第 1 章 导论', children: [] };
    const ch2 = { page: 30, title: '第 2 章 运动学', children: [] };

    // 3a. Per-book serial queue: Save #2 waits until Save #1 finishes; Book B runs on its own queue
    const gate1 = deferred();
    const gate2 = deferred();
    let callIdx = 0;
    currentResponder = () => {
      callIdx += 1;
      return callIdx === 1 ? gate1.promise : (callIdx === 2 ? Promise.resolve({ ok: true }) : gate2.promise);
    };

    bookCtx.BookMode.prepare(bookCtx.state.path, sampleParse, { mode: 'book', completed: [] });
    const p1 = bookCtx.BookMode.saveChapterRecap(ch1, { summary: '初版小结', recap: '初版复述', evidence_pages: [12] });
    const p2 = bookCtx.BookMode.saveChapterRecap(ch1, { summary: '修订小结', recap: '修订复述', evidence_pages: [12, 14] });
    assert.equal(saveCalls.length, 1, 'second save on same book must wait while first save is in flight');
    assert.equal(bookCtx.BookMode.hasUnsavedDraft(ch1), true, 'draft must NOT be cleared before server confirms');

    // Switch to Book B while Book A save #1 is still in flight
    bookCtx.state.sha = 'book-b-sha';
    bookCtx.state.path = 'data/workspaces/books/files/book-b.pdf';
    bookCtx.BookMode.prepare(bookCtx.state.path, sampleParse, { mode: 'book', completed: [] });
    const pBookB = bookCtx.BookMode.saveChapterRecap(ch2, { summary: 'Book B 小结', recap: 'Book B 复述', evidence_pages: [30] });
    assert.equal(saveCalls.length, 2, 'different book has independent queue without blocking on Book A');
    assert.equal(saveCalls[1].path, 'data/workspaces/books/files/book-b.pdf');
    await pBookB;

    // Now finish Book A Save #1 -> queued Save #2 fires serially on Book A's captured path!
    gate1.resolve({ ok: true });
    await flushMicrotasks();
    assert.equal(saveCalls.length, 3, 'queued second save for Book A runs immediately after first completes');
    assert.equal(saveCalls[2].path, 'data/workspaces/books/files/book-a.pdf', 'queued save must use Book A path, never Book B');
    assert.equal(saveCalls[2].patch.book_progress.recaps['[12,"第 1 章 导论"]'].summary, '修订小结');
    gate2.resolve({ ok: true });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert(!storage.get('studyone:books:book:book-a-sha:draft'), 'Book A draft key cleared after confirmed serial save');

    // 3b. Failed server save keeps draft, shows error + retry button, survives reopen against stale server record, and clears after retry succeeds
    bookCtx.state.sha = 'book-a-sha';
    bookCtx.state.path = 'data/workspaces/books/files/book-a.pdf';
    const staleServerRecord = { mode: 'book', completed: [], recaps: {} };
    bookCtx.BookMode.prepare(bookCtx.state.path, sampleParse, staleServerRecord);
    await bookCtx.BookMode.render();
    bookCtx.BookMode.pageChanged(12);

    // Server fails (returns null just like reader.html saveStore on HTTP error)
    currentResponder = () => Promise.resolve(null);
    const sumTextarea = panes.sumpane.find(n => n.id === 's1-chapter-summary-text');
    const recapTextarea = panes.sumpane.find(n => n.id === 's1-chapter-recap-text');
    const doneBtn = panes.sumpane.find(n => typeof n.className === 'string' && n.className.includes('book-recap-done'));
    const retryBtn = panes.sumpane.find(n => typeof n.className === 'string' && n.className.includes('book-recap-retry'));
    const statusEl = panes.sumpane.find(n => n.className === 'book-save-status' && n.getAttribute('role') === 'status');

    sumTextarea.value = '失败时不能丢的公式推导';
    sumTextarea.oninput();
    recapTextarea.value = '闭卷复述草稿内容';
    recapTextarea.oninput();
    doneBtn.onclick();
    await flushMicrotasks();

    assert(statusEl.textContent.includes('保存失败'), `must display failure instead of false success, got: ${statusEl.textContent}`);
    assert.equal(retryBtn.hidden, false, 'retry button must unhide after save failure');
    assert.equal(bookCtx.BookMode.hasUnsavedDraft(ch1), true, 'unsaved draft must remain after failure');

    // Simulate closing and reopening the book when server returns old staleServerRecord
    bookCtx.BookMode.reset();
    bookCtx.BookMode.prepare(bookCtx.state.path, sampleParse, staleServerRecord);
    await bookCtx.BookMode.render();
    bookCtx.BookMode.pageChanged(12);

    const restoredRecap = bookCtx.BookMode.getChapterRecap(ch1);
    assert.equal(restoredRecap.summary, '失败时不能丢的公式推导', 'reopen must NOT overwrite unsynced draft with stale server value');
    assert.equal(restoredRecap.recap, '闭卷复述草稿内容');
    assert(panes.routepane.textContent.includes('1 / 3 章已完成'), 'unsynced chapter completion must also survive reopen');

    const retryBtnAfterReopen = panes.sumpane.find(n => typeof n.className === 'string' && n.className.includes('book-recap-retry'));
    const statusAfterReopen = panes.sumpane.find(n => n.className === 'book-save-status' && n.getAttribute('role') === 'status');
    assert.equal(retryBtnAfterReopen.hidden, false, 'retry button remains visible after reopen while pending sync');

    // Now server recovers -> click Retry
    currentResponder = () => Promise.resolve({ ok: true });
    await retryBtnAfterReopen.onclick();
    await flushMicrotasks();

    assert(statusAfterReopen.textContent.includes('重试成功'), `expected retry success status, got: ${statusAfterReopen.textContent}`);
    assert.equal(retryBtnAfterReopen.hidden, true, 'retry button hides after confirmed retry');
    assert.equal(bookCtx.BookMode.hasUnsavedDraft(ch1), false, 'draft cleared only after confirmed server save');
    assert(!storage.get('studyone:books:book:book-a-sha:draft'), 'localStorage pending draft removed after confirmation');

    // A completion-only save must never acknowledge an unsubmitted recap editor.
    bookCtx.BookMode.pageChanged(12);
    const unsent = panes.sumpane.find(n => n.id === 's1-chapter-summary-text');
    unsent.value = '未提交的小结'; unsent.oninput();
    const completion = panes.routepane.find(n => n.tagName === 'INPUT' && n.type === 'checkbox');
    completion.checked = true;
    await completion.onchange();
    assert.equal(bookCtx.BookMode.hasUnsavedDraft(ch1), true);
    bookCtx.BookMode.pageChanged(30); bookCtx.BookMode.pageChanged(12);
    assert.equal(panes.sumpane.find(n => n.id === 's1-chapter-summary-text').value, '未提交的小结');

    // Empty or unconfirmed JSON is not a business acknowledgement.
    for (const invalid of [{}, {ok: false}, null]) {
      currentResponder = () => Promise.resolve(invalid);
      const outcome = await bookCtx.BookMode.saveChapterRecap(ch1, {summary:'保留草稿',recap:'复述',evidence_pages:[12]});
      assert.equal(outcome.ok, false);
      assert(storage.has('studyone:books:book:book-a-sha:draft'));
    }

    // A -> B -> A: an old failure must not overwrite the reopened A snapshot.
    const oldA = deferred(), newA = deferred();
    currentResponder = () => oldA.promise;
    const savingOld = bookCtx.BookMode.saveChapterRecap(ch1, {summary:'旧 A',recap:'旧',evidence_pages:[12]});
    bookCtx.BookMode.reset();
    bookCtx.state.sha = 'book-b-sha'; bookCtx.state.path = 'b.pdf';
    bookCtx.BookMode.prepare('b.pdf', sampleParse, staleServerRecord);
    bookCtx.BookMode.reset();
    bookCtx.state.sha = 'book-a-sha'; bookCtx.state.path = 'data/workspaces/books/files/book-a.pdf';
    bookCtx.BookMode.prepare(bookCtx.state.path, sampleParse, staleServerRecord);
    currentResponder = () => newA.promise;
    const savingNew = bookCtx.BookMode.saveChapterRecap(ch1, {summary:'新 A',recap:'新',evidence_pages:[12]});
    oldA.resolve(null); await flushMicrotasks();
    assert.equal(JSON.parse(storage.get('studyone:books:book:book-a-sha:draft')).payload.recaps['[12,"第 1 章 导论"]'].summary, '新 A');
    newA.resolve(null); await Promise.all([savingOld, savingNew]);
    assert.equal(JSON.parse(storage.get('studyone:books:book:book-a-sha:draft')).payload.recaps['[12,"第 1 章 导论"]'].summary, '新 A');

  }

  // =========================================================================
  // 4. reader.html: double-click Google Translate explicit consent & toggle switch
  // =========================================================================
  {
    const startIdx = readerHtml.indexOf('(function bindInstantTranslate()');
    const endMarker = '$("#scroll").addEventListener("scroll"';
    const endIdx = readerHtml.indexOf(endMarker, startIdx);
    assert(startIdx > 0 && endIdx > startIdx, 'could not locate bindInstantTranslate block in reader.html');
    const translateBlock = readerHtml.slice(startIdx, endIdx);

    const trStore = new Map();
    const trEls = new Map();
    for (const id of [
      's1-translate-dock', 's1-tr-input', 's1-tr-out', 's1-tr-context',
      's1-tr-toggle', 's1-tr-dblclick-toggle', 's1-tr-consent', 's1-tr-resize', 'pages',
    ]) {
      const el = new MiniElement(id === 's1-tr-input' ? 'textarea' : 'div');
      el.id = id;
      trEls.set('#' + id, el);
    }
    const consentEl = trEls.get('#s1-tr-consent');
    consentEl.hidden = true;
    // Allow consent buttons inside consentEl.innerHTML to be clicked in fake DOM
    let acceptBtn = null;
    let declineBtn = null;
    consentEl.querySelector = sel => {
      if (sel === '#s1-tr-consent-accept') {
        acceptBtn = new MiniElement('button');
        return acceptBtn;
      }
      if (sel === '#s1-tr-consent-decline') {
        declineBtn = new MiniElement('button');
        return declineBtn;
      }
      return null;
    };

    const pagesNode = trEls.get('#pages');
    const textAnchor = { nodeType: 3, parentElement: pagesNode };
    pagesNode.contains = target => target === pagesNode || target === textAnchor;

    let translateCalls = [];
    let popoverOpened = 0;
    let selectedWord = 'epistemology';

    const trCtx = {
      $: sel => trEls.get(sel) || null,
      pagesEl: pagesNode,
      state: { sel: 0, paras: [{ text: 'Epistemology studies justified belief.' }] },
      localStorage: {
        getItem: k => (trStore.has(k) ? trStore.get(k) : null),
        setItem: (k, v) => trStore.set(k, String(v)),
        removeItem: k => trStore.delete(k),
      },
      document: {
        body: new MiniElement('body'),
      },
      window: {
        innerHeight: 900,
        addEventListener() {},
        getSelection: () => ({
          isCollapsed: false,
          anchorNode: textAnchor,
          toString: () => selectedWord,
          removeAllRanges() {},
        }),
      },
      setTimeout: fn => { fn(); return 1; },
      clearTimeout() {},
      extractSelectionPageRects: () => ({ page: 1, rects: [{ x: 0.1, y: 0.2, w: 0.15, h: 0.02 }] }),
      hitAtPoint: () => ({ dataset: { i: '0' } }),
      hideHighlightPopover() {},
      openHighlightPopover: () => { popoverOpened += 1; },
      setTranslateUnderline() {},
      normalizeReaderErrText: s => String(s || ''),
      isModelSettingError: () => false,
      settingsActionBtnHtml: () => '',
      escapeHtml: s => String(s ?? ''),
      async fetch(url, opts) {
        translateCalls.push({ url, body: JSON.parse(opts.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, translated: '认识论', dict: [] }),
        };
      },
    };
    trCtx.window.document = trCtx.document;
    trCtx.globalThis = trCtx;

    vm.runInNewContext(translateBlock, trCtx, { filename: 'reader-translate.js' });
    const privacy = trCtx.window.__s1TranslatePrivacy;
    const dblToggle = trEls.get('#s1-tr-dblclick-toggle');

    // Initial state: no consent, toggle unchecked, double-click does NOT call /api/translate and shows consent prompt
    assert.equal(privacy.hasConsent(), false);
    assert.equal(dblToggle.checked, false);
    pagesNode.dispatch('dblclick', { type: 'dblclick', detail: 2, clientX: 50, clientY: 50 });
    await flushMicrotasks();
    assert.equal(translateCalls.length, 0, 'first double-click without consent must NEVER send external request');
    assert.equal(consentEl.hidden, false, 'first double-click must show explicit external consent notice');
    assert(consentEl.innerHTML.includes('Google Translate'), 'consent notice must disclose Google Translate external send');

    trCtx.window.__s1ResetTranslateContext(true);
    assert.equal(consentEl.hidden, true);
    trEls.get('#s1-tr-input').value = 'new document';
    acceptBtn.dispatch('click');
    await flushMicrotasks();
    assert.equal(translateCalls.length, 0, 'old consent action cannot translate new document input');
    trStore.clear();
    pagesNode.dispatch('dblclick', {type:'dblclick', detail:2, clientX:50, clientY:50});
    await flushMicrotasks();

    // Decline consent -> persists disabled state, zero network calls, subsequent double-click falls back locally
    declineBtn.dispatch('click');
    await flushMicrotasks();
    assert.equal(translateCalls.length, 0);
    assert.equal(trStore.get(privacy.DBLCLICK_KEY), '0');
    assert.equal(dblToggle.checked, false);
    assert.equal(consentEl.hidden, true);

    pagesNode.dispatch('dblclick', { type: 'dblclick', detail: 2, clientX: 50, clientY: 50 });
    await flushMicrotasks();
    assert.equal(translateCalls.length, 0, 'double-click while disabled must send zero requests');
    assert.equal(popoverOpened, 1, 'double-click while disabled falls back to local highlight popover');

    // User turns toggle ON -> still requires explicit consent first
    dblToggle.checked = true;
    dblToggle.dispatch('change');
    assert.equal(consentEl.hidden, false, 'enabling toggle before consenting must prompt for consent');
    assert.equal(dblToggle.checked, false, 'toggle stays unchecked until consent is accepted');
    assert.equal(translateCalls.length, 0);

    // Accept consent -> persists consent + enabled to localStorage and translates pending text
    acceptBtn.dispatch('click');
    await flushMicrotasks();
    assert.equal(trStore.get(privacy.CONSENT_KEY), 'granted');
    assert.equal(trStore.get(privacy.DBLCLICK_KEY), '1');
    assert.equal(dblToggle.checked, true);
    assert.equal(translateCalls.length, 1, 'accepting consent triggers the pending fast translation');
    assert.equal(translateCalls[0].body.text, 'epistemology');
    assert(trEls.get('#s1-tr-out').innerHTML.includes('认识论'));

    // Subsequent double-click while consented & enabled translates directly
    selectedWord = 'ontology';
    pagesNode.dispatch('dblclick', { type: 'dblclick', detail: 2, clientX: 50, clientY: 50 });
    await flushMicrotasks();
    assert.equal(translateCalls.length, 2);
    assert.equal(translateCalls[1].body.text, 'ontology');

    // User turns toggle OFF anytime -> blocks further double-click external requests immediately
    dblToggle.checked = false;
    dblToggle.dispatch('change');
    assert.equal(trStore.get(privacy.DBLCLICK_KEY), '0');
    selectedWord = 'phenomenology';
    pagesNode.dispatch('dblclick', { type: 'dblclick', detail: 2, clientX: 50, clientY: 50 });
    await flushMicrotasks();
    assert.equal(translateCalls.length, 2, 'turning off double-click switch must prevent external requests');
  }

  console.log('PASS Round 2 reader: serial book progress persistence, double-click translate consent/switch, redundancy removal & theme token cascade');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
