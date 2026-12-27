'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// 1. Test reading-notebook.js: #13 (source.text search), #20 (cited page), #04 (deleted guard), TBD-7 (no duplicate title)
{
  const src = fs.readFileSync('web/reading-notebook.js', 'utf8');
  const ctx = {
    entryNames: { note: '独立笔记', formula: '公式', clip: '收藏', question: '待解决', review: '读后回顾' },
    askCitationState(ask) {
      if (ask.id === 'a1') return { cited: [4], sources: [{ idx: 1, page: 1 }, { idx: 4, page: 4 }] };
      return null;
    },
  };
  vm.createContext(ctx);
  vm.runInContext(src.slice(0, src.indexOf('function clearParagraphSelection')), ctx);

  const paras = [{ page: 1, text: 'Abstract about VAE.' }, { page: 4, text: 'Cited result on page 4.' }];
  const saved = [
    { kind: 'clip', title: '分层讲解', detail: '直白解释', page: 1, source: { idx: 0, page: 1, text: 'Abstract about VAE.' } },
  ];
  const asks = [
    { id: 'a1', q: '什么是MDN和RNN', discussion_title: '什么是MDN和RNN', a: '回答1', sources: [{ idx: 1, page: 1 }, { idx: 4, page: 4 }] },
    { id: 'a2', q: '已删除问题', a: '已删除回答', deleted: true },
  ];
  const entries = ctx.notebookEntries(paras, [], [], asks, [], saved);
  // #04 deleted ask filtered
  assert.equal(entries.filter(e => e.kind === '讨论').length, 1);
  // #20 cited page 4 preferred over first input page 1
  const askEntry = entries.find(e => e.kind === '讨论');
  assert.equal(askEntry.page, 4);
  // TBD-7 no duplicate "什么是MDN和RNN · 什么是MDN和RNN"
  assert.equal(askEntry.text, '什么是MDN和RNN');
  // #13 source.text searchable for clip
  const found = ctx.filterNotebook(entries, '', 'Abstract');
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, '收藏');
}

// 2. Test reading-export.js: #04 deleted guard, #15 discussion session & image context
{
  const src = fs.readFileSync('web/reading-export.js', 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(0, src.indexOf('const exportButton')), ctx);
  const doc = ctx.buildReadingExport({
    title: 'World Models',
    date: '2026-12-27',
    paras: [{ page: 3, text: 'VAE paragraph.' }],
    asks: [
      { q: '这张图说明了什么', discussion_title: 'VAE 结构讨论', a: '编码器压缩到潜变量 z。', images: [{ name: 'fig5.png' }], sources: [{ idx: 0, page: 3, text: 'VAE paragraph.' }] },
      { q: '已删讨论', a: '不应导出', discussion_deleted: true },
    ],
  });
  const md = ctx.readingExportMarkdown(doc);
  assert.ok(md.includes('VAE 结构讨论'));
  assert.ok(md.includes('附图上下文：本轮包含 1 张截图/图表'));
  assert.ok(!md.includes('已删讨论'));
}

// 3. Test reader.html static checks: TBD-7 placeholder, #03 reset hook, #16 rollback
{
  const html = fs.readFileSync('web/reader.html', 'utf8');
  assert.ok(html.includes('id="notebook-query" type="search" placeholder="搜索"'));
  assert.ok(html.includes('window.__s1ResetTranslateContext'));
  assert.ok(html.includes('window.__s1ResetTranslateContext(true);'));
  assert.ok(html.includes('if (!saved && currentSession(path, token))'));
  // TBD-4: native PDF link annotations preserved with http/https allowlist & internal dest jump
  assert.ok(html.includes('page.getAnnotations()'));
  assert.ok(html.includes('pdf-link-layer'));
  assert.ok(html.includes('parsed.protocol === "http:" || parsed.protocol === "https:"'));
  assert.ok(html.includes('doc.getDestination(a.dest)'));
}

// 4. Test paragraph-explain.js: #12 preserves 英文关键表达 + TBD-5 SSE streaming & provisional plain extraction
{
  const src = fs.readFileSync('web/paragraph-explain.js', 'utf8');
  assert.ok(src.includes('英文关键表达：'));
  assert.ok(src.includes('{ ...state.paras[idx], idx }'));
  assert.ok(src.includes('stream: true'));
  const ctx = { TextDecoder, Uint8Array };
  vm.createContext(ctx);
  vm.runInContext(src.slice(0, src.indexOf('function requestParagraphExplanation')), ctx);
  assert.equal(ctx.extractProvisionalPlain('{"plain":"第一句。\\n第二句'), '第一句。\n第二句');
  const encoder = new TextEncoder();
  const payload = [
    'event: progress\ndata: {"phase":"generation"}\n\n',
    'event: delta\ndata: {"text":"{\\"plain\\":\\"流式草稿","verified":false}\n\n',
    'event: heartbeat\ndata: {}\n\n',
    'event: result\ndata: {"explanation":{"plain":"核对后直白解释","background":"背景","expressions":[]},"cached":false}\n\n',
  ].join('');
  let sent = false;
  const fakeRes = {
    body: {
      getReader: () => ({
        async read() {
          if (sent) return { done: true };
          sent = true;
          return { done: false, value: encoder.encode(payload) };
        },
        async cancel() {},
      }),
    },
  };
  const phases = [], deltas = [];
  ctx.consumeExplainSSE(fakeRes, p => phases.push(p), d => deltas.push(d)).then(res => {
    assert.deepEqual(phases, ['generation']);
    assert.equal(deltas.length, 1);
    assert.equal(res.explanation.plain, '核对后直白解释');
  });
}

// 5. Test reading-editor.js: TBD-9 persistent clip state + #17 reviewTemplate detail & sync button
{
  const src = fs.readFileSync('web/reading-editor.js', 'utf8');
  assert.ok(src.includes('function isClipSaved('));
  assert.ok(src.includes("window.addEventListener('s1:entries-changed'"));
  assert.ok(src.includes('同步最新笔记'));
  assert.ok(src.includes('e.detail ? e.detail.replace'));
}

// 6. Test book-mode.js: #05 chapterDrafts + #06 explicit limit validation
{
  const src = fs.readFileSync('web/book-mode.js', 'utf8');
  assert.ok(src.includes('const chapterDrafts = new Map()'));
  assert.ok(src.includes('function validateChapterRecap('));
  assert.ok(src.includes('未保存草稿（跨章已保留）'));
  assert.ok(src.includes('请精简后再保存'));
}

console.log('PASS ux audit reader group B + TBD-7 + TBD-9');
