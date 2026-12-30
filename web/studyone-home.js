/* StudyOne Home Hub controller */
(function (global) {
  'use strict';

  const CHANNEL_SHORT = {
    api: '兼容 API',
    app: 'ChatGPT · App Server',
    cli: 'ChatGPT · CLI',
    agy: 'Antigravity · CLI',
  };

  const inFlightRefresh = new WeakMap();
  const boundDocs = new WeakSet();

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
      if (textEl) { textEl.textContent = '未连接'; textEl.className = 's1-pill s1-status-bad'; }
      if (visEl) { visEl.textContent = '未连接'; visEl.className = 's1-pill s1-status-bad'; }
      if (revEl) { revEl.textContent = '配置版本 未连接'; }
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
      metricsEl.innerHTML = '<span class="s1-metric s1-status-bad">无法读取工作区摘要，请检查本地服务状态</span>';
      recentEl.innerHTML = '<li class="s1-empty-hint">连接本地服务后刷新页面以载入最近记录。</li>';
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
      const emptyCodeCopy = info.continueShown ? '最近学习已显示在上方续学条。' : courseCount > 0
        ? '进入工作区选择已有课程开始学习，或继续导入新课。'
        : '进入工作区导入第一节课的录像、逐字稿或课件。';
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
        : `<li class="s1-empty-hint">${emptyCodeCopy}</li>`;
      return;
    }

    const unit = wsId === 'books' ? '本书籍' : '篇文献';
    const emptyDocCopy = info.continueShown ? '最近阅读已显示在上方续学条。' : Number(info.doc_count) > 0
      ? '暂无最近打开记录，可进入工作区选择已有文档。' : wsId === 'books'
      ? '进入技术书籍导入 PDF，或从旧版书库按需复制。'
      : '进入文献阅读导入 PDF，或从旧版书库按需复制。';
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
      : `<li class="s1-empty-hint">${emptyDocCopy}</li>`;
  }

  function continueHref(item) {
    const route = {literature: 'literature', books: 'books', code: '(?:learn|code)'}[item?.workspace];
    return route && typeof item.href === 'string' && !/[\\\s]/.test(item.href)
      && new RegExp('^/' + route + '(?:[?#]|$)').test(item.href) ? item.href : '';
  }

  function continueTime(ts) {
    const date = new Date(Number(ts) * 1000);
    if (!Number.isFinite(date.getTime()) || Number(ts) <= 0) return '';
    const delta = Date.now() - date.getTime();
    if (delta >= 0 && delta < 60000) return '刚刚';
    const days = Math.floor((new Date().setHours(0,0,0,0) - new Date(date).setHours(0,0,0,0)) / 86400000);
    if (days === 0) return '今天 ' + date.toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'});
    if (days === 1) return '昨天';
    if (days > 1 && days <= 30) return days + ' 天前';
    return date.toLocaleDateString('zh-CN');
  }

  function renderContinue(doc, item) {
    const link = doc.getElementById('s1-continue');
    const copy = doc.getElementById('s1-hero-copy');
    const href = continueHref(item);
    if (!link) return href;
    link.hidden = !href;
    if (copy) copy.hidden = Boolean(href);
    if (!href) { link.removeAttribute?.('href'); return ''; }
    link.href = href;
    link.dataset.space = {literature:'lit', books:'book', code:'code'}[item.workspace];
    link.replaceChildren();
    for (const [className, text, tag] of [
      ['kind', {literature:'文献阅读', books:'技术书籍', code:'课程与知识学习'}[item.workspace], 'span'],
      ['title', item.title || '继续上次学习', 'strong'],
      ['when', continueTime(item.updated_at), 'span'], ['go','继续','span'],
    ]) {
      const child = doc.createElement(tag);
      child.className = 's1-continue-' + className; child.textContent = text;
      link.appendChild(child);
    }
    return href;
  }

  function renderSummary(doc, summary) {
    const selectedHref = renderContinue(doc, summary?.continue_learning);
    const workspaces = Object.fromEntries(Object.entries(summary?.workspaces || {}).map(([id, info]) => [id, {
      ...info, continueShown: Boolean(selectedHref && Array.isArray(info?.recent) && info.recent.some(row => row.href === selectedHref)),
      recent: Array.isArray(info?.recent) ? info.recent.filter(row => row.href !== selectedHref) : [],
    }]));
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
        copy.textContent = `检测到旧版书库（${legacy.pdf_count || 0} 份 PDF，${legacy.store_count || 0} 份阅读记录）。选择目标工作区后按需复制导入。`;
      }
    }
  }

  function syncFallbackSettingsEntry(doc, healthy) {
    const fallbackBtn = doc?.getElementById?.('s1-hero-settings');
    if (!fallbackBtn) return;
    const shellHost = doc?.getElementById?.('s1-shell-root');
    const hasTopSettings = Boolean(doc?.getElementById?.('s1-settings-btn') || shellHost?.innerHTML);
    fallbackBtn.hidden = Boolean(healthy && hasTopSettings);
  }

  function refresh(doc = global.document) {
    if (doc && typeof doc === 'object' && inFlightRefresh.has(doc)) {
      return inFlightRefresh.get(doc);
    }
    const task = (async () => {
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
        syncFallbackSettingsEntry(doc, Boolean(health && summary));
        if (statusEl) {
          if (!healthRes.ok || !summaryRes.ok) {
            statusEl.className = 's1-status-bad';
            statusEl.textContent = '本地服务暂时无法读取状态。请刷新页面重试；仍无法连接时，确认服务已启动，再打开设置中心检查模型配置。';
          } else {
            statusEl.className = '';
            statusEl.textContent = '三工作区存储、缓存、笔记与后台任务彼此独立。';
          }
        }
        return { health, summary };
      } catch (err) {
        renderHealth(doc, null);
        renderSummary(doc, null);
        syncFallbackSettingsEntry(doc, false);
        if (statusEl) {
          statusEl.className = 's1-status-bad';
          statusEl.textContent = '无法连接本地服务。请确认服务已启动后刷新页面；若仍失败，请查看本地服务日志。';
        }
        return null;
      }
    })().finally(() => {
      if (doc && typeof doc === 'object') inFlightRefresh.delete(doc);
    });

    if (doc && typeof doc === 'object') inFlightRefresh.set(doc, task);
    return task;
  }

  function init(doc = global.document) {
    const supportsSavedEvent = Boolean(
      doc
      && doc === global.document
      && typeof global.CustomEvent === 'function'
      && typeof doc.addEventListener === 'function'
    );
    const openSettings = () => global.StudyOneSettings?.open(
      supportsSavedEvent ? {} : { onSaved: () => refresh(doc) }
    );

    const headerHost = doc.getElementById('s1-shell-root');
    if (headerHost && global.StudyOneShell?.mountHeader) {
      global.StudyOneShell.mountHeader(headerHost, {
        current: 'home',
        onOpenSettings: openSettings,
      });
    }

    if (doc && typeof doc === 'object' && !boundDocs.has(doc)) {
      boundDocs.add(doc);
      doc.getElementById('s1-hero-settings')?.addEventListener('click', openSettings);
      doc.getElementById('s1-legacy-open')?.addEventListener('click', () => {
        const target = doc.getElementById('s1-legacy-banner-target')?.value || 'literature';
        global.StudyOneShell?.openLegacyImporter(target, () => refresh(doc));
      });
      doc.addEventListener?.('studyone:settings-saved', () => void refresh(doc));
    }

    return refresh(doc);
  }

  global.StudyOneHome = { init, refresh, renderHealth, renderSummary, resolveTextChannel, CHANNEL_SHORT, continueHref, continueTime };

  if (global.document && global.document.readyState !== 'loading' && global.document.getElementById('s1-shell-root')) {
    void init(global.document);
  } else if (global.document?.addEventListener) {
    global.document.addEventListener('DOMContentLoaded', () => {
      if (global.document.getElementById('s1-shell-root')) void init(global.document);
    });
  }
})(globalThis);
