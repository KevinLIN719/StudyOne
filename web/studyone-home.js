/* StudyOne Home Hub controller */
(function (global) {
  'use strict';

  const CHANNEL_SHORT = {
    api: '兼容 API',
    app: 'ChatGPT · App Server',
    cli: 'ChatGPT · CLI',
    agy: 'Antigravity · CLI',
  };

  function escapeHtml(text) {
    return global.StudyOneShell
      ? global.StudyOneShell.escapeHtml(text)
      : String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function formatTime(ts) {
    return global.StudyOneShell ? global.StudyOneShell.formatTime(ts) : '';
  }

  function resolveTextChannel(llm) {
    if (!llm) return 'api';
    const explicit = llm.channel || llm.provider;
    if (explicit && CHANNEL_SHORT[explicit]) return explicit;
    const base = String(llm.base || '');
    if (base === 'agy://local' || base.startsWith('agy://') || llm.model === 'agy-cli') return 'agy';
    if (base === 'codex://local' || base.startsWith('codex://')) {
      return llm.model === 'codex-cli' ? 'cli' : 'app';
    }
    return explicit || 'api';
  }

  function renderHealth(doc, health) {
    const textEl = doc.getElementById('s1-health-text');
    const visEl = doc.getElementById('s1-health-vision');
    const revEl = doc.getElementById('s1-health-rev');
    if (!health) {
      if (textEl) { textEl.textContent = '读取失败'; textEl.className = 's1-pill s1-status-bad'; }
      if (visEl) { visEl.textContent = '读取失败'; visEl.className = 's1-pill s1-status-bad'; }
      if (revEl) { revEl.textContent = '配置版本 读取失败'; }
      return;
    }
    const llm = health.text || health.llm || {};
    const vis = health.vision || {};
    const textReady = Boolean(llm.ready ?? llm.key_set);
    const visReady = Boolean(vis.ready ?? vis.key_set);
    if (textEl) {
      if (!textReady) {
        textEl.textContent = '未配置';
        textEl.className = 's1-pill';
      } else {
        const ch = resolveTextChannel(llm);
        textEl.textContent = `${CHANNEL_SHORT[ch] || ch} · ${llm.model || '已配置'}`;
        textEl.className = 's1-pill s1-pill-ok';
      }
    }
    if (visEl) {
      if (!visReady) {
        visEl.textContent = '未配置';
        visEl.className = 's1-pill';
      } else {
        const vch = vis.channel || resolveTextChannel(vis);
        visEl.textContent = `${CHANNEL_SHORT[vch] || vch} · ${vis.model || '已配置'}`;
        visEl.className = 's1-pill s1-pill-ok';
      }
    }
    if (revEl) {
      revEl.textContent = `配置版本 ${health.config_revision || '—'}${health.demo ? ' · 演示只读模式' : ''}`;
    }
  }

  function renderWorkspaceCard(doc, wsId, info) {
    const metricsEl = doc.getElementById(`s1-metrics-${wsId}`);
    const recentEl = doc.getElementById(`s1-recent-${wsId}`);
    if (!metricsEl || !recentEl) return;
    if (!info) {
      metricsEl.innerHTML = '<span class="s1-metric s1-status-bad">工作区摘要读取失败</span>';
      recentEl.innerHTML = '';
      return;
    }
    const tasks = info.tasks || {};
    const activeTasks = (tasks.queued || 0) + (tasks.running || 0);
    if (wsId === 'code') {
      const courseCount = Number(info.course_count ?? 0);
      metricsEl.innerHTML = `
        <span class="s1-metric"><strong>${escapeHtml(courseCount)}</strong>门课程</span>
        <span class="s1-metric"><strong>${escapeHtml(info.active_sessions ?? 0)}</strong>个练习会话</span>
        <span class="s1-metric"><strong>${escapeHtml(activeTasks)}</strong>项进行中任务</span>`;
      const recent = Array.isArray(info.recent) ? info.recent : [];
      const emptyCodeCopy = courseCount > 0
        ? '尚无已保存的学习会话，可进入开始已有课程或导入新课。'
        : '尚无课程或练习会话，进入后可导入录像、逐字稿与课件。';
      recentEl.innerHTML = recent.length
        ? recent.map(row => {
          const rawHref = (typeof row.href === 'string' && row.href.startsWith('/'))
            ? row.href
            : `/code?course=${encodeURIComponent(row.course_id || '')}&session=${encodeURIComponent(row.session_id || '')}`;
          const href = rawHref.replace(/["'<>]/g, '');
          const label = row.title || row.course_title || row.course_id || row.lec_id || '课程练习';
          const prefix = row.track_title && !String(label).includes(row.track_title) ? `${row.track_title} · ` : '';
          const tsText = formatTime(row.last_accessed || row.updated);
          return `<li><a href="${href}">
            <span class="s1-recent-name">${escapeHtml(prefix + label)}</span>
            <span class="s1-muted">${escapeHtml(tsText || '继续练习 →')}</span>
          </a></li>`;
        }).join('')
        : `<li class="s1-muted">${emptyCodeCopy}</li>`;
      return;
    }

    const unit = wsId === 'books' ? '本书籍' : '篇文献';
    metricsEl.innerHTML = `
      <span class="s1-metric"><strong>${escapeHtml(info.doc_count ?? 0)}</strong>${unit}</span>
      <span class="s1-metric"><strong>${escapeHtml(activeTasks)}</strong>项进行中任务</span>
      ${tasks.failed ? `<span class="s1-metric"><strong class="s1-status-bad">${escapeHtml(tasks.failed)}</strong>项失败</span>` : ''}`;
    const recent = Array.isArray(info.recent) ? info.recent : [];
    recentEl.innerHTML = recent.length
      ? recent.map(row => {
        const rawHref = (typeof row.href === 'string' && row.href.startsWith('/'))
          ? row.href
          : `/${wsId}?doc=${encodeURIComponent(row.doc_id)}`;
        const href = rawHref.replace(/["'<>]/g, '');
        const tsText = formatTime(row.last_accessed || row.updated);
        return `<li><a href="${href}">
          <span class="s1-recent-name">${escapeHtml(row.name || row.doc_id)}</span>
          <span class="s1-muted">${escapeHtml(tsText)}</span>
        </a></li>`;
      }).join('')
      : `<li class="s1-muted">该工作区暂无文档，可进入后选择 PDF 或从旧书库按需复制。</li>`;
  }

  function renderSummary(doc, summary) {
    const workspaces = summary ? (summary.workspaces || {}) : {};
    renderWorkspaceCard(doc, 'literature', summary ? workspaces.literature : null);
    renderWorkspaceCard(doc, 'books', summary ? workspaces.books : null);
    renderWorkspaceCard(doc, 'code', summary ? workspaces.code : null);

    const banner = doc.getElementById('s1-legacy-banner');
    const copy = doc.getElementById('s1-legacy-copy');
    const legacy = summary?.legacy || {};
    if (banner && copy) {
      const show = Boolean(summary && legacy.available && (legacy.pdf_count > 0 || legacy.store_count > 0));
      banner.hidden = !show;
      if (show) {
        copy.textContent = `检测到旧版书库（${legacy.pdf_count || 0} 份 PDF，${legacy.store_count || 0} 份阅读记录）。可按需复制到文献阅读或技术书籍工作区。`;
      }
    }
  }

  async function refresh(doc = global.document) {
    const statusEl = doc.getElementById('s1-home-status');
    try {
      const [healthRes, summaryRes] = await Promise.all([
        global.fetch('/api/health'),
        global.fetch('/api/workspaces/summary'),
      ]);
      const healthBody = await healthRes.json().catch(() => null);
      const summaryBody = await summaryRes.json().catch(() => null);
      const health = healthRes.ok ? healthBody : null;
      const summary = summaryRes.ok ? summaryBody : null;
      renderHealth(doc, health);
      renderSummary(doc, summary);
      if (statusEl) {
        if (!healthRes.ok || !summaryRes.ok) {
          const errs = [];
          if (!healthRes.ok) errs.push(healthBody?.error || `模型状态 HTTP ${healthRes.status}`);
          if (!summaryRes.ok) errs.push(summaryBody?.error || `工作区摘要 HTTP ${summaryRes.status}`);
          statusEl.className = 's1-status-bad';
          statusEl.textContent = `状态读取失败：${errs.join('；')}`;
        } else {
          statusEl.className = '';
          statusEl.textContent = '三工作区存储、缓存、笔记与后台任务彼此独立。';
        }
      }
      return { health, summary };
    } catch (err) {
      renderHealth(doc, null);
      renderSummary(doc, null);
      if (statusEl) {
        statusEl.className = 's1-status-bad';
        statusEl.textContent = '摘要加载失败：' + (err.message || err);
      }
      return null;
    }
  }

  function init(doc = global.document) {
    const headerHost = doc.getElementById('s1-shell-root');
    if (headerHost && global.StudyOneShell?.mountHeader) {
      global.StudyOneShell.mountHeader(headerHost, {
        current: 'home',
        onOpenSettings: () => global.StudyOneSettings?.open({ onSaved: () => refresh(doc) }),
      });
    }
    doc.getElementById('s1-hero-settings')?.addEventListener('click', () => {
      global.StudyOneSettings?.open({ onSaved: () => refresh(doc) });
    });
    doc.getElementById('s1-legacy-open')?.addEventListener('click', () => {
      global.StudyOneShell?.openLegacyImporter('literature', () => refresh(doc));
    });
    doc.querySelectorAll('[data-import-legacy]').forEach(btn => {
      btn.addEventListener('click', () => {
        global.StudyOneShell?.openLegacyImporter(btn.dataset.importLegacy, () => refresh(doc));
      });
    });
    doc.addEventListener('studyone:settings-saved', () => void refresh(doc));
    return refresh(doc);
  }

  global.StudyOneHome = { init, refresh, renderHealth, renderSummary, resolveTextChannel, CHANNEL_SHORT };

  if (global.document && global.document.readyState !== 'loading' && global.document.getElementById('s1-shell-root')) {
    void init(global.document);
  } else if (global.document?.addEventListener) {
    global.document.addEventListener('DOMContentLoaded', () => {
      if (global.document.getElementById('s1-shell-root')) void init(global.document);
    });
  }
})(globalThis);
