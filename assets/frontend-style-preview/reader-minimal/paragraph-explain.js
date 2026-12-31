/* Selecting a paragraph is free; explanation is requested only on expand. */
const paragraphExplanationRequests = new Map();

function extractProvisionalPlain(raw) {
  const match = /"plain"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(String(raw || ''));
  if (!match) return '';
  return match[1]
    .replace(/\\n/g, '\n')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

async function consumeExplainSSE(response, onProgress, onDelta) {
  const reader = response.body?.getReader?.();
  if (!reader) throw new Error('浏览器不支持流式读取');
  const decoder = new TextDecoder();
  let buffer = '', eventName = '', dataLines = [], finalResult = null;
  function dispatchBlock() {
    if (!dataLines.length) { eventName = ''; return; }
    const raw = dataLines.join('\n');
    const name = eventName || 'message';
    eventName = ''; dataLines = [];
    let data = {};
    try { data = JSON.parse(raw); } catch { return; }
    if (name === 'heartbeat') return;
    if (name === 'progress') { onProgress?.(data.phase || 'generation'); return; }
    if (name === 'delta') { onDelta?.(String(data.text || '')); return; }
    if (name === 'result') { finalResult = data; return; }
    if (name === 'error' || name === 'cancelled') {
      throw new Error(data.message || (name === 'cancelled' ? '讲解已取消' : '讲解失败'));
    }
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? '' : (lines.pop() || '');
      for (const line of lines) {
        if (!line) { dispatchBlock(); continue; }
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      if (done) { dispatchBlock(); break; }
    }
  } finally {
    if (typeof reader.cancel === 'function') reader.cancel().catch(() => {});
  }
  if (!finalResult || !finalResult.explanation) throw new Error('讲解流未返回有效结果');
  return finalResult;
}

function requestParagraphExplanation(path, idx, token, callbacks = {}) {
  const key = JSON.stringify([path, idx, token]);
  if (!paragraphExplanationRequests.has(key)) {
    const listeners = new Set([callbacks]);
    const emitProgress = phase => { for (const cb of listeners) cb.onProgress?.(phase); };
    const emitDelta = text => { for (const cb of listeners) cb.onDelta?.(text); };
    const request = (async () => {
      let data = null;
      const canStream = typeof TextDecoder === 'function';
      if (canStream) {
        const res = await fetch('/api/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, idx, stream: true }),
        });
        const ctype = String(res.headers?.get?.('content-type') || '');
        if (res.ok && ctype.includes('text/event-stream')) {
          data = await consumeExplainSSE(res, emitProgress, emitDelta);
        } else if (res.status !== 403) {
          const parsed = await res.json().catch(() => ({}));
          if (!res.ok || parsed.error) throw new Error(parsed.error || '讲解失败');
          data = parsed;
        }
      }
      if (!data) {
        const response = await fetch('/api/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, idx }),
        });
        const parsed = await response.json();
        if (!response.ok || parsed.error) throw new Error(parsed.error || '讲解失败');
        data = parsed;
      }
      if (path === state.path && token === state.annoToken && !data.cached) {
        usageAdd(data.explanation.meta); saveStore({ usage: state.usage }, path);
      }
      return data;
    })();
    request._listeners = listeners;
    paragraphExplanationRequests.set(key, request);
    request.finally(() => paragraphExplanationRequests.delete(key)).catch(() => {});
  } else if (callbacks) {
    paragraphExplanationRequests.get(key)?._listeners?.add(callbacks);
  }
  return paragraphExplanationRequests.get(key);
}

function renderLayeredExplanation(idx) {
  const root = $('#layered-explanation');
  if (!root) return;
  const drawer = document.createElement('details');
  drawer.className = 'srcbox';
  const title = document.createElement('summary'); title.textContent = '分层讲解'; drawer.appendChild(title);
  const content = document.createElement('div'); drawer.appendChild(content); root.appendChild(drawer);
  let loaded = false, pending = false;
  const phaseText = {
    generation: '正在生成分层讲解…',
    review: '正在对照原文核对…',
    revision: '正在根据原文修订…',
  };
  drawer.addEventListener('toggle', async () => {
    if (!drawer.open || loaded || pending) return;
    const path = state.path, token = state.annoToken;
    pending = true;
    const statusLine = document.createElement('p');
    statusLine.className = 'hint';
    statusLine.textContent = '正在整理讲解并对照原文核对…';
    const draftBox = document.createElement('p');
    draftBox.hidden = true;
    content.replaceChildren(statusLine, draftBox);
    if (typeof setReadingCompanionExplanationStatus === 'function') setReadingCompanionExplanationStatus('loading');
    let rawDraft = '';
    try {
      const data = await requestParagraphExplanation(path, idx, token, {
        onProgress(phase) {
          if (path !== state.path || token !== state.annoToken || !root.isConnected || state.sel !== idx) return;
          statusLine.textContent = phaseText[phase] || '正在整理讲解…';
        },
        onDelta(chunk) {
          if (path !== state.path || token !== state.annoToken || !root.isConnected || state.sel !== idx) return;
          rawDraft += chunk;
          const plain = extractProvisionalPlain(rawDraft);
          if (plain) {
            draftBox.hidden = false;
            draftBox.textContent = plain;
            statusLine.textContent = '草稿生成中（待原文核对）…';
          }
        },
      });
      if (path !== state.path || token !== state.annoToken) return;
      const result = data.explanation;
      if (!root.isConnected || state.sel !== idx) return;
      content.replaceChildren();
      const add = (tag, text) => { const node = document.createElement(tag); node.textContent = text; content.appendChild(node); return node; };
      add('h4', '直白解释'); add('p', result.plain);
      const background = document.createElement('details');
      const backgroundTitle = document.createElement('summary'); backgroundTitle.textContent = '必要背景'; background.appendChild(backgroundTitle);
      const backgroundText = document.createElement('p'); backgroundText.textContent = result.background || '暂无补充背景'; background.appendChild(backgroundText);
      content.appendChild(background);
      if (result.expressions.length) {
        const expressions = document.createElement('details');
        const expressionsTitle = document.createElement('summary'); expressionsTitle.textContent = '英文关键表达'; expressions.appendChild(expressionsTitle); content.appendChild(expressions);
        for (const expression of result.expressions) {
          const quote = document.createElement('blockquote'); quote.textContent = expression.quote;
          const meaning = document.createElement('p'); meaning.textContent = expression.meaning;
          expressions.append(quote, meaning);
        }
      }
      const clipParts = [result.plain, result.background].filter(Boolean);
      if (Array.isArray(result.expressions) && result.expressions.length) {
        const exprLines = result.expressions
          .map(e => [e?.quote, e?.meaning].filter(Boolean).join(' — '))
          .filter(Boolean);
        if (exprLines.length) clipParts.push('英文关键表达：\n' + exprLines.map(line => '- ' + line).join('\n'));
      }
      const sourcePara = state.paras[idx] ? { ...state.paras[idx], idx } : null;
      if (typeof addClipButton === 'function') addClipButton(content, '分层讲解', clipParts.join('\n\n'), sourcePara);
      loaded = true;
      if (typeof setReadingCompanionExplanationStatus === 'function') setReadingCompanionExplanationStatus('ready');
    } catch (error) {
      if (path === state.path && token === state.annoToken && root.isConnected && state.sel === idx) {
        content.textContent = '讲解未完成：' + error.message + '。折叠后重新展开可重试。';
        if (typeof setReadingCompanionExplanationStatus === 'function') setReadingCompanionExplanationStatus('error');
      }
    } finally { pending = false; }
  });
}
