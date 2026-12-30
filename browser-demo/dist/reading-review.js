/* Read-only evidence review for the document currently open in the reader. */
(function (global) {
  'use strict';
  let epoch = 0;
  const drawer = document.getElementById('review-drawer');
  if (!drawer) return;
  const list = document.getElementById('review-list');
  const count = document.getElementById('review-count');
  const hint = document.getElementById('review-hint');
  const title = document.getElementById('review-title');
  function element(tag, text, cls) {
    const el = document.createElement(tag); el.textContent = text || '';
    if (cls) el.className = cls;
    return el;
  }
  function reset() {
    epoch++; drawer.hidden = true; drawer.open = false;
    list.replaceChildren(); hint.textContent = ''; count.textContent = '';
  }
  async function refresh() {
    const ws = global.StudyOneWorkspace?.workspace;
    const sha = state.sha, path = state.path, token = state.annoToken;
    const seq = ++epoch;
    if (!sha || !['literature','books'].includes(ws)) { reset(); return; }
    const current = () => seq === epoch && sha === state.sha && path === state.path && token === state.annoToken;
    title.textContent = ws === 'books' ? '证据页复习' : '待核查原文';
    try {
      const response = await fetch('/api/workspaces/' + ws + '/review-queue');
      const data = await response.json();
      if (!current()) return;
      if (!response.ok || !Array.isArray(data.items)) throw new Error('review unavailable');
      const rows = data.items.filter(row => row && row.doc_id === sha);
      const others = new Map();
      for (const row of data.items) {
        if (row && row.doc_id !== sha && typeof row.href === 'string'
            && new RegExp('^/' + ws + '\\?doc=[a-f0-9]{64}(?:[&#]|$)').test(row.href)
            && !/[\\\\\s]/.test(row.href)) others.set(row.doc_id, row);
      }
      const errorCount = Array.isArray(data.errors) ? data.errors.length : 0;
      drawer.hidden = !rows.length && !others.size && !errorCount;
      count.textContent = String(rows.length);
      hint.textContent = errorCount ? `有 ${errorCount} 份记录无法读取，已跳过` : '';
      hint.hidden = !errorCount;
      list.replaceChildren();
      let visible = 0;
      const more = element('button', '再显示 8 条', 'review-more'); more.type = 'button';
      function showMore() {
        more.remove();
        for (const row of rows.slice(visible, visible + 8)) {
          const li = element('li', '', 'review-item'); li.dataset.status = row.status || '';
          const page = Number(row.page);
          if (Number.isInteger(page) && page > 0) {
            const jump = element('button', `第 ${page} 页`, 'cite review-jump'); jump.type = 'button';
            jump.onclick = () => { if (current() && state.doc) gotoPage(page); };
            li.append(jump);
          } else li.append(element('span', '待定位', 'hint'));
          li.dataset.workspace = ws;
          const claim = row.text || row.summary || row.quote || row.question || '原文记录';
          const status = {pending:'待核查', '支持':'支持', '不支持':'不支持', '部分支持':'部分支持', '信息不足':'信息不足'}[row.status] || '待核查';
          const kind = {note:'笔记',highlight:'高亮',bookmark:'书签',chapter_evidence:'章节证据'}[row.kind] || '阅读记录';
          if (ws === 'books') li.append(element('span', kind, 'review-kind'));
          const claimEl = element('span', claim, 'review-claim'); claimEl.title = claim;
          li.append(claimEl);
          if (ws !== 'books') li.append(element('span', status, 'review-status'));
          const source = row.source_text || row.quote;
          const detailParts = [source, row.reason, row.summary, row.question].filter(value => typeof value === 'string' && value.trim());
          if (detailParts.length || claim.length > 100) {
            const details = element('details');
            details.append(element('summary', ws === 'books' ? '记录详情' : '原文与理由'));
            if (claim.length > 100 && claim !== source && claim !== row.summary && claim !== row.reason) { const full = element('p', claim, 'review-full-claim'); full.tabIndex = 0; details.append(full); }
            if (source) { const quote = element('blockquote', source); quote.tabIndex = 0; details.append(quote); }
            if (row.reason) details.append(element('p', row.reason));
            if (row.summary) details.append(element('p', row.summary));
            if (row.question) details.append(element('p', `书签问题：${row.question}`));
            li.append(details);
          }
          list.append(li);
        }
        visible += 8;
        if (visible < rows.length) list.append(more);
      }
      more.onclick = showMore; showMore();
      if (others.size) {
        const row = others.values().next().value;
        const li = element('li'); const link = element('a', `其他 ${others.size} ${ws === 'books' ? '本书籍也有证据页' : '篇论文也有待核查项'}`);
        link.href = row.href; li.append(link); list.append(li);
      }
    } catch {
      if (!current()) return;
      drawer.hidden = false; list.replaceChildren(); count.textContent = '';
      hint.hidden = false; hint.textContent = '复习清单暂时无法读取，重新展开可重试。';
    }
  }
  drawer.addEventListener('toggle', () => { if (drawer.open) void refresh(); });
  global.ReadingReview = {reset, refresh};
})(globalThis);
