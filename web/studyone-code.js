/* StudyOne Code & Framework Learning Workspace (D1-style Tutor + Skill Tree + Roadmap) */
(function (global) {
  'use strict';

  function escapeHtml(text) {
    return global.StudyOneShell
      ? global.StudyOneShell.escapeHtml(text)
      : String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function storageGet(key) {
    try { return global.localStorage?.getItem(key) ?? null; }
    catch { return null; }
  }

  function storageSet(key, val) {
    try {
      if (val == null || val === '') global.localStorage?.removeItem(key);
      else global.localStorage?.setItem(key, val);
    } catch { /* ignore */ }
  }

  function draftStorageKey(sessionId) {
    return `studyone:code:draft:${sessionId}`;
  }

  function legacyBrowserHistory(courseId) {
    try {
      const raw = storageGet('studyprism:' + courseId);
      if (!raw) return null;
      const arr = JSON.parse(raw);
      return Array.isArray(arr) && arr.length >= 2 && arr.length % 2 === 0 ? arr : null;
    } catch {
      return null;
    }
  }

  function formatInlineMarkdown(raw) {
    let s = escapeHtml(raw);
    const codeTokens = [];
    s = s.replace(/`([^`]+)`/g, (_, inner) => {
      const idx = codeTokens.length;
      const refMatch = inner.match(/^([A-Za-z0-9_./-]+\.(?:py|js|html|yml|json)|Dockerfile):(\d+)(?:[–-](\d+))?$/);
      if (refMatch) {
        const normalized = `${refMatch[1]}:${refMatch[2]}-${refMatch[3] || refMatch[2]}`;
        codeTokens.push(`<button type="button" class="s1-md-ref-btn" data-jump-ref="${normalized}">📄 ${inner}</button>`);
      } else {
        codeTokens.push(`<code>${inner}</code>`);
      }
      return `\u0000CODE${idx}\u0000`;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
    return s;
  }

  function extractRefsFromMarkdown(markdown) {
    const src = String(markdown ?? '');
    if (!src) return [];
    const seen = new Set();
    const out = [];
    const re = /`([A-Za-z0-9_./-]+\.(?:py|js|html|yml|json)|Dockerfile):(\d+)(?:[–-](\d+))?`/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const normalized = `${m[1]}:${m[2]}-${m[3] || m[2]}`;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    }
    return out;
  }

  function renderTutorMarkdown(markdown) {
    const src = String(markdown ?? '').replace(/\r\n/g, '\n');
    if (!src.trim()) return '';
    const lines = src.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^```([A-Za-z0-9_-]*)\s*$/);
      if (fence) {
        const lang = fence[1] || 'text';
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          buf.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        out.push(`<div class="s1-md-codewrap"><div class="s1-md-codelang">${escapeHtml(lang)}</div><pre><code>${escapeHtml(buf.join('\n'))}</code></pre></div>`);
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      if (/^---+$/.test(line.trim())) {
        out.push('<hr class="s1-divider">');
        i++;
        continue;
      }

      const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        out.push(`<h${level}>${formatInlineMarkdown(hMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      // Markdown table
      if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:| -]+\|\s*$/.test(lines[i + 1])) {
        const headerCells = line.trim().slice(1, -1).split('|').map(c => c.trim());
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          rows.push(lines[i].trim().slice(1, -1).split('|').map(c => c.trim()));
          i++;
        }
        out.push(
          `<table><thead><tr>${headerCells.map(c => `<th>${formatInlineMarkdown(c)}</th>`).join('')}</tr></thead>` +
          `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${formatInlineMarkdown(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
        );
        continue;
      }

      // Blockquote
      if (line.trim().startsWith('>')) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        out.push(`<blockquote>${qLines.map(formatInlineMarkdown).join('<br>')}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
          i++;
        }
        out.push(`<ul>${items.map(it => `<li>${formatInlineMarkdown(it)}</li>`).join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i++;
        }
        out.push(`<ol>${items.map(it => `<li>${formatInlineMarkdown(it)}</li>`).join('')}</ol>`);
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].startsWith('```') &&
        !/^(#{1,3})\s+/.test(lines[i]) &&
        !/^---+$/.test(lines[i].trim()) &&
        !lines[i].trim().startsWith('>') &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !(lines[i].trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s:| -]+\|\s*$/.test(lines[i + 1]))
      ) {
        pLines.push(lines[i]);
        i++;
      }
      out.push(`<p>${pLines.map(formatInlineMarkdown).join('<br>')}</p>`);
    }
    return out.join('');
  }

  async function apiJson(url, options) {
    const res = await global.fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `请求失败 (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function createController(doc = global.document) {
    const state = {
      currentTrack: 'studyone-code',
      tracks: [{ track_id: 'studyone-code', title: 'StudyOne 代码框架', builtin: true }],
      trackAssets: new Map(),
      frameworkCache: new Map(),
      layoutMode: 'code',
      rightPane: storageGet('studyone:code:rightPane') === 'tutor' ? 'tutor' : 'slides',
      activeExerciseId: null,
      courses: {},
      learning: {},
      skillGraph: null,
      configRevision: '',
      currentCourse: '',
      sessions: [],
      activeSession: null,
      selectedHelp: null,
      highlightedRef: '',
      sourceCache: new Map(),
      activeTaskId: null,
      inFlight: false,
      lastTutorError: null,
      draftTimer: null,
      navigationEpoch: 0,
      mediaEpoch: 0,
      draftEdit: 0,
      draftSave: null,
      draftFailure: null,
      activeRun: null,
      assetEpochs: new Map(),
      catalogLoadError: '',
      interactionsBound: false,
    };

    const $ = id => doc.getElementById(id);
    const skillModal = global.StudyOneSkillTree?.createModalController?.(doc) || null;
    const mediaStage = global.StudyOneMediaStage?.createStageController?.(doc, {
      onJumpStep: (idx, autoPlay) => {
        void jumpToStepIndex(idx, autoPlay);
      },
      onSelectExercise: (ex, optText) => {
        selectExercise(ex, optText);
      },
      onRevealAnswer: exId => {
        void revealAnswer(exId);
      },
      onOpenCourseSource: filename => {
        void openCourseSource(filename);
      },
      onJumpSlidePage: () => {
        setRightPane('slides', false);
      },
      onCheckpointQuiz: () => {
        openCurrentStepQuiz();
      },
      onToggleLayout: () => {
        setLayoutMode(state.layoutMode === 'video' ? 'code' : 'video');
      },
      onViewModeChange: mode => {
        if (mode === 'video') setRightPane('tutor', false);
        else if (mode === 'slides' || mode === 'split') setRightPane('slides', false);
      },
      onScrollToTutor: () => {
        setRightPane('tutor', false);
        $('s1-answer')?.focus?.();
      },
    }) || null;
    let resumeEpoch = 0;
    let ingestBusy = false;
    function resumeHref(row) {
      if (!row || !['failed','interrupted','cancelled','draft_ready'].includes(row.status)
          || !/^[a-zA-Z0-9_-]+$/.test(row.track_id) || !/^[a-zA-Z0-9_-]+$/.test(row.lec_id)
          || typeof row.href !== 'string' || !row.href.startsWith('/learn?') || /[\\\s]/.test(row.href)) return '';
      const params = new URLSearchParams(row.href.slice(7));
      return params.get('track') === row.track_id && params.get('lecture') === row.lec_id ? row.href : '';
    }
    async function refreshResumeQueue() {
      const drawer = $('s1-resume-drawer');
      if (!drawer) return;
      const seq = ++resumeEpoch;
      if (ingestBusy) { drawer.hidden = true; return; }
      const list = $('s1-resume-list'), hint = $('s1-resume-hint');
      try {
        const data = await apiJson('/api/workspaces/code/resume-queue');
        if (seq !== resumeEpoch || ingestBusy) return;
        if (!Array.isArray(data.items)) throw new Error('Invalid queue');
        const rows = data.items.filter(resumeHref);
        const ordered = [...rows.filter(r => r.status === 'draft_ready'), ...rows.filter(r => r.status !== 'draft_ready')];
        const errors = Array.isArray(data.errors) ? data.errors.length : 0;
        drawer.hidden = !rows.length && !errors;
        $('s1-resume-count').textContent = String(rows.length);
        list.innerHTML = '';
        const el = (tag, text, cls) => { const node = doc.createElement(tag); node.textContent = text || ''; if (cls) node.className = cls; return node; };
        for (const row of ordered) {
          const li = el('li', '', 's1-resume-item'); li.dataset.status = row.status;
          const node = row.track_id === state.currentTrack ? (state.skillGraph?.nodes || []).find(n => n.lec_id === row.lec_id) : null;
          const name = node?.title || `未命名讲次 · ${row.lec_id}`;
          const nameEl = el('span', name, 's1-resume-name'); nameEl.title = name;
          li.append(nameEl);
          const status = {failed:'失败',interrupted:'已中断',cancelled:'已取消',draft_ready:'草稿待发布'}[row.status];
          const stage = {prepare:'准备材料',transcribe:'转写',pass_a:'分析',pass_b:'分析',pass_c_outline:'生成提纲',pass_c_exercises:'生成练习',complete:'完成'}[row.stage];
          li.append(el('span', status + (stage ? ' · ' + stage : ''), 's1-resume-state'));
          if (row.error_summary) {
            const error = el('span', row.error_summary, 's1-resume-hint'); error.title = row.error_summary;
            li.append(error);
          }
          if (name.length > 20 || (row.error_summary || '').length > 28) {
            const details = el('details', '', 's1-resume-details');
            details.append(el('summary', '查看完整信息'));
            const content = el('div', '', 's1-resume-full'); content.tabIndex = 0;
            content.setAttribute('role', 'region'); content.setAttribute('aria-label', '讲次完整信息');
            content.append(el('p', name));
            if (row.error_summary) content.append(el('p', row.error_summary));
            details.append(content); li.append(details);
          }
          const link = el('a', row.status === 'draft_ready' ? '检查并发布' : '续办', 's1-btn s1-btn-outline s1-btn-sm s1-resume-action');
          link.href = resumeHref(row); li.append(link); list.append(li);
        }
        hint.hidden = !errors; hint.textContent = errors ? `有 ${errors} 个讲次的记录无法读取` : '';
      } catch {
        if (seq !== resumeEpoch || ingestBusy) return;
        drawer.hidden = false; list.innerHTML = ''; $('s1-resume-count').textContent = '';
        hint.hidden = false; hint.textContent = '续办清单暂时无法读取，重新展开可重试。';
      }
    }
    function onIngestQueueState({visible, active}) {
      const busy = visible || active;
      if (busy === ingestBusy) return;
      ingestBusy = busy;
      if (busy) { resumeEpoch++; const drawer = $('s1-resume-drawer'); if (drawer) drawer.hidden = true; }
      else void refreshResumeQueue();
    }
    const ingestModal = global.StudyOneCourseIngest?.createModalController?.(doc, {
      onQueueState: onIngestQueueState,
      onTracksChanged: nextTracks => {
        state.tracks = Array.isArray(nextTracks) ? nextTracks : state.tracks;
        renderTrackSelect();
      },
      onPublished: async (tid) => {
        invalidateTrackAssets(tid);
        const ctx = navigationContext();
        await loadTracks();
        if (!isCurrent(ctx)) return;
        await switchTrack(tid);
      },
      onStartLearning: async (tid, lid) => {
        const ctx = navigationContext();
        if (state.currentTrack !== tid) {
          await loadTracks();
          if (!isCurrent(ctx)) return;
          if (!await switchTrack(tid)) return;
        }
        const node = (state.skillGraph?.nodes || []).find(n => n.lec_id === lid);
        if (node?.id) await openNodeById(node.id);
      },
    }) || null;

    function isCourseTrack() {
      return Boolean(state.currentTrack && state.currentTrack !== 'studyone-code');
    }

    function navigationContext() {
      return { epoch: state.navigationEpoch, track: state.currentTrack, course: state.currentCourse,
        sessionId: state.activeSession?.session_id };
    }

    function isCurrent(ctx) {
      // Navigation-scoped check: every course/session/track switch bumps navigationEpoch via beginNavigation().
      // ctx.sessionId is preserved in the snapshot for callers that explicitly assert same-session writes.
      return ctx.epoch === state.navigationEpoch && ctx.track === state.currentTrack;
    }

    function clearDraftTimer() {
      if (state.draftTimer !== null) global.clearTimeout(state.draftTimer);
      state.draftTimer = null;
    }

    function beginNavigation() {
      clearDraftTimer();
      state.navigationEpoch++;
      state.mediaEpoch++;
      state.inFlight = false;
      state.draftFailure = null;
      setGeneratingUi(false);
      const stream = $('s1-stream-preview');
      if (stream) { stream.hidden = true; stream.innerHTML = ''; }
      mediaStage?.destroy?.();
      return navigationContext();
    }

    function scheduleDraft() {
      clearDraftTimer();
      const ctx = navigationContext();
      if (!ctx.sessionId || state.inFlight) return;
      state.draftTimer = global.setTimeout(() => {
        state.draftTimer = null;
        if (isCurrent(ctx) && state.activeSession?.session_id === ctx.sessionId) void saveDraftToServer();
      }, 1500);
    }

    function trackQs(params = {}, track = state.currentTrack) {
      const qs = new URLSearchParams();
      if (track && track !== 'studyone-code') qs.set('track', track);
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      const str = qs.toString();
      return str ? '?' + str : '';
    }

    function setStatus(id, text, cls = 's1-muted') {
      const el = $(id);
      if (!el) return;
      el.className = cls;
      el.textContent = text || '';
    }

    function renderLearningDocs() {
      const mapping = [
        ['s1-doc-path', 'LEARNING_PATH.md'],
        ['s1-doc-tree', 'TECH_TREE.md'],
        ['s1-doc-matrix', 'SKILL_MATRIX.md'],
      ];
      for (const [id, key] of mapping) {
        const el = $(id);
        if (el) el.textContent = state.learning[key] || '未找到对应学习文档';
      }
    }

    function renderSkillSidebar() {
      const host = $('s1-skill-tree-sidebar');
      if (!host || !state.skillGraph || !global.StudyOneSkillTree?.renderSidebarTree) return;
      global.StudyOneSkillTree.renderSidebarTree(host, state.skillGraph, {
        currentCourse: state.currentCourse,
        onOpenNode: nodeId => void openNodeById(nodeId),
        onOpenModal: tab => openSkillModal(tab),
      });
      host.querySelectorAll?.('[data-open-modal]')?.forEach(btn => {
        btn.classList?.remove?.('s1-btn-primary');
        if (btn.dataset?.openModal === 'tree') btn.textContent = '技能树';
      });
      if (isCourseTrack()) {
        const focusSec = host.querySelector?.('.s1-focus-section');
        if (focusSec) focusSec.hidden = true;
      }
    }

    function currentTrackTitle() {
      const found = state.tracks.find(t => t.track_id === state.currentTrack);
      return found?.title || state.currentTrack || '';
    }

    function openSkillModal(tab = 'tree') {
      if (!skillModal || !state.skillGraph) return;
      const currentNodeId = state.activeSession?.node_id
        || state.courses[state.currentCourse]?.node_id
        || (state.skillGraph?.nodes?.[0]?.id)
        || 'D1';
      skillModal.open(state.skillGraph, {
        tab,
        selectedNodeId: currentNodeId,
        trackTitle: currentTrackTitle(),
        onOpenNode: nodeId => void openNodeById(nodeId),
        onSaveRoadmap: isCourseTrack() ? undefined : async payload => {
          const updatedGraph = await apiJson('/api/workspaces/code/roadmap', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          await refreshCoursesMeta();
          state.skillGraph = updatedGraph;
          populateCourseSelect();
          renderSkillSidebar();
          return updatedGraph;
        },
      });
    }

    async function loadTracks() {
      try {
        const res = await apiJson('/api/workspaces/code/tracks');
        if (Array.isArray(res?.tracks) && res.tracks.length) {
          state.tracks = res.tracks;
        }
      } catch {
        // Backward-compatible fallback for older servers or isolated unit mocks
        if (!state.tracks.length) {
          state.tracks = [{ track_id: 'studyone-code', title: 'StudyOne 代码框架', builtin: true }];
        }
      }
      renderTrackSelect();
      return state.tracks;
    }

    function renderTrackSelect() {
      const sel = $('s1-track-select');
      if (!sel) return;
      sel.innerHTML = state.tracks.map(t =>
        `<option value="${escapeHtml(t.track_id)}">${escapeHtml(t.title || t.track_id)}</option>`
      ).join('');
      sel.value = state.currentTrack;
    }

    function renderCourseRoadmap() {
      const host = $('s1-course-roadmap');
      if (!host) return;
      if (!isCourseTrack()) {
        host.hidden = true;
        host.innerHTML = '';
        return;
      }
      const nodes = Array.isArray(state.skillGraph?.nodes) ? state.skillGraph.nodes : [];
      if (!nodes.length) {
        host.hidden = false;
        host.innerHTML = '<div class="s1-roadmap-empty"><p class="s1-muted" style="margin:0">尚未发布讲次</p></div>';
        return;
      }
      host.hidden = false;
      const curCourse = state.courses[state.currentCourse];
      const curSteps = Array.isArray(state.activeSession?.steps)
        ? state.activeSession.steps
        : (Array.isArray(curCourse?.steps) ? curCourse.steps : []);
      const curStepIdx = Number(state.activeSession?.current_step_index ?? 0);
      const doneSet = new Set(state.activeSession?.completed_steps || []);

      host.innerHTML = `
        <div class="s1-roadmap-list">
          ${nodes.map((n, idx) => {
            const cur = n.course_id === state.currentCourse;
            const stepsSublist = (cur && curSteps.length)
              ? `<div class="s1-roadmap-steps" role="list">
                  ${curSteps.map((st, sIdx) => {
                    const isCurStep = sIdx === curStepIdx;
                    const isDoneStep = doneSet.has(st.id);
                    return `<button type="button" class="s1-roadmap-step${isCurStep ? ' is-current' : ''}${isDoneStep ? ' is-done' : ''}" data-rm-step="${sIdx}">
                      <span>${sIdx + 1}. ${escapeHtml(st.title)}</span>
                      ${isDoneStep ? '<span class="s1-rm-step-done" aria-label="已完成">✓</span>' : ''}
                    </button>`;
                  }).join('')}
                </div>`
              : '';
            return `<div class="s1-roadmap-group">
              <button type="button" class="s1-roadmap-item${cur ? ' is-current' : ''}${n.status === 'mastered' ? ' is-mastered' : ''}" data-rm-node="${escapeHtml(n.id)}" aria-expanded="${cur ? 'true' : 'false'}">
                <span class="s1-rm-main">
                  <span class="s1-rm-title">${idx + 1}. ${escapeHtml(n.title)}</span>
                </span>
                <small class="s1-rm-prog">${n.completed_count || 0}/${n.steps_total || 0}</small>
              </button>
              ${stepsSublist}
            </div>`;
          }).join('')}
        </div>
      `;
      host.querySelectorAll?.('[data-rm-node]').forEach(btn => {
        btn.addEventListener('click', () => void openNodeById(btn.dataset.rmNode));
      });
      host.querySelectorAll?.('[data-rm-step]').forEach(btn => {
        btn.addEventListener('click', () => {
          const sIdx = Number(btn.dataset.rmStep);
          const targetStep = curSteps[sIdx];
          if (targetStep && Array.isArray(targetStep.video_span)) {
            mediaStage?.seekTo?.(targetStep.video_span[0]);
          }
          void jumpToStepIndex(sIdx);
        });
      });
    }

    function setSidebarCollapsed(collapsed) {
      state.sidebarCollapsed = Boolean(collapsed);
      storageSet('studyone:code:sidebarCollapsed', state.sidebarCollapsed ? '1' : '');
      const root = $('s1-code-root');
      if (root?.classList?.toggle) root.classList.toggle('is-sidebar-collapsed', state.sidebarCollapsed);
      const btn = $('s1-sidebar-toggle-btn');
      if (btn) {
        btn.textContent = state.sidebarCollapsed ? '›' : '‹';
        btn.setAttribute?.('aria-expanded', String(!state.sidebarCollapsed));
      }
    }

    function syncCatalogErrorUi() {
      const hasCourses = Object.keys(state.courses || {}).length > 0;
      const sidebarRetry = $('s1-sidebar-retry-btn');
      if (sidebarRetry) {
        sidebarRetry.hidden = !(hasCourses && state.catalogLoadError);
      }
      const emptyRetry = $('s1-catalog-retry-btn');
      if (emptyRetry) {
        emptyRetry.hidden = hasCourses || !state.catalogLoadError;
      }
    }

    function syncEmptyCourseState() {
      const hasCourses = Object.keys(state.courses || {}).length > 0;
      const emptyBox = $('s1-main-empty');
      const copyEl = $('s1-main-empty-copy');
      const cardEl = $('s1-course-card');
      if (emptyBox) emptyBox.hidden = hasCourses;
      if (cardEl) cardEl.hidden = !hasCourses;
      if (copyEl) {
        copyEl.textContent = (!hasCourses && state.catalogLoadError)
          ? `课程目录加载失败：${state.catalogLoadError}。请重试或直接导入课程。`
          : '还没有课程。导入第一节课的录像、逐字稿或课件';
        copyEl.className = (!hasCourses && state.catalogLoadError)
          ? 's1-main-empty-copy s1-status-bad'
          : 's1-main-empty-copy';
      }
      syncCatalogErrorUi();
      if (!hasCourses) {
        const mediaEl = $('s1-media-stage');
        const srcEl = $('s1-source-stage');
        const drawersEl = $('s1-mid-drawers');
        if (mediaEl) mediaEl.hidden = true;
        if (srcEl) srcEl.hidden = true;
        if (drawersEl) drawersEl.hidden = true;
      }
      return hasCourses;
    }

    function setGeneratingUi(generating) {
      const sendBtn = $('s1-send-btn');
      const cancelBtn = $('s1-cancel-btn');
      const ckBtn = $('s1-start-checkpoint-btn');
      const llmBtn = $('s1-start-llm-btn');
      if (cancelBtn) cancelBtn.hidden = true;
      if (ckBtn) ckBtn.disabled = generating;
      if (llmBtn) llmBtn.disabled = generating;
      if (sendBtn) {
        sendBtn.disabled = false;
        if (generating) {
          sendBtn.textContent = '停止生成';
          sendBtn.dataset.generating = '1';
          sendBtn.classList?.remove?.('s1-btn-primary');
          sendBtn.classList?.add?.('s1-btn-outline');
        } else {
          sendBtn.textContent = '提交';
          delete sendBtn.dataset.generating;
          sendBtn.classList?.remove?.('s1-btn-outline');
          sendBtn.classList?.add?.('s1-btn-primary');
        }
      }
    }

    function clearSourceStageDom() {
      const tabsEl = $('s1-source-tabs');
      const listEl = $('s1-source-list');
      const extraDetails = $('s1-extra-sources-details');
      const extraList = $('s1-extra-sources-list');
      if (tabsEl) tabsEl.innerHTML = '';
      if (listEl) listEl.innerHTML = '';
      if (extraList) extraList.innerHTML = '';
      if (extraDetails) extraDetails.hidden = true;
    }

    function syncRightPane() {
      const isVideo = isCourseTrack() && state.layoutMode === 'video';
      const tabsEl = $('s1-right-tabs');
      const slidesPanel = $('s1-slides-panel');
      const tutorPanel = $('s1-panel-tutor');
      const sourcePanel = $('s1-source-viewer-panel');
      const tabSlides = $('s1-right-tab-slides');
      const tabTutor = $('s1-right-tab-tutor');
      const tabSource = $('s1-right-tab-source');
      if (tabsEl) tabsEl.hidden = !isVideo;
      if (!isVideo) {
        if (slidesPanel) slidesPanel.hidden = true;
        if (sourcePanel) sourcePanel.hidden = true;
        if (tutorPanel) tutorPanel.hidden = false;
        return;
      }
      const pane = (state.rightPane === 'source' && tabSource && !tabSource.hidden)
        ? 'source'
        : (state.rightPane === 'tutor' ? 'tutor' : 'slides');
      if (slidesPanel) slidesPanel.hidden = pane !== 'slides';
      if (tutorPanel) tutorPanel.hidden = pane !== 'tutor';
      if (sourcePanel) sourcePanel.hidden = pane !== 'source';
      if (tabSlides) {
        tabSlides.setAttribute?.('aria-selected', pane === 'slides' ? 'true' : 'false');
        tabSlides.classList?.toggle?.('is-active', pane === 'slides');
      }
      if (tabTutor) {
        tabTutor.setAttribute?.('aria-selected', pane === 'tutor' ? 'true' : 'false');
        tabTutor.classList?.toggle?.('is-active', pane === 'tutor');
      }
      if (tabSource) {
        tabSource.setAttribute?.('aria-selected', pane === 'source' ? 'true' : 'false');
        tabSource.classList?.toggle?.('is-active', pane === 'source');
      }
    }

    function setRightPane(pane, persist = false) {
      state.rightPane = (pane === 'tutor' || pane === 'source') ? pane : 'slides';
      if (persist && state.rightPane !== 'source') storageSet('studyone:code:rightPane', state.rightPane);
      syncRightPane();
    }

    async function openCourseSource(filename, rel = '') {
      if (!isCourseTrack() || !filename) return;
      const ctx = navigationContext();
      const tabSource = $('s1-right-tab-source');
      const panel = $('s1-source-viewer-panel');
      if (!panel) return;
      if (tabSource) {
        tabSource.hidden = false;
        tabSource.textContent = `源码 · ${filename}`;
      }
      setRightPane('source', false);
      panel.innerHTML = `<div class="s1-course-src-head"><strong>${escapeHtml(filename)}</strong></div><p class="s1-muted" style="margin:8px 0">正在本地授权目录查找…</p>`;
      try {
        const qs = new URLSearchParams({ name: filename });
        if (rel) qs.set('rel', rel);
        const data = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(ctx.track)}/course-source?${qs.toString()}`);
        if (!isCurrent(ctx)) return;
        if (!data?.found) {
          panel.innerHTML = `
            <div class="s1-course-src-head">
              <strong>${escapeHtml(filename)}</strong>
            </div>
            <p class="s1-muted" style="margin:8px 0">本地授权目录中未找到 <code>${escapeHtml(filename)}</code>（该文件可能仅为课件中的示例代码，未作为独立源码文件提供）。</p>
          `;
          return;
        }
        const matches = Array.isArray(data.matches) ? data.matches : [];
        const pickerHtml = matches.length > 1
          ? `<select id="s1-course-src-rel" aria-label="选择源码文件版本">${matches.map(m =>
            `<option value="${escapeHtml(m.rel)}"${m.rel === data.relative_path ? ' selected' : ''}>${escapeHtml(m.label)}</option>`
          ).join('')}</select>`
          : `<span class="s1-muted s1-course-src-rel">${escapeHtml(data.relative_path || filename)}</span>`;
        const numbered = String(data.content || '').replace(/\r\n?/g, '\n').split('\n')
          .map((line, i) => `${String(i + 1).padStart(4, ' ')}  ${line}`).join('\n');
        panel.innerHTML = `
          <div class="s1-course-src-head">
            <strong>${escapeHtml(data.filename || filename)}</strong>
            ${pickerHtml}
          </div>
          <pre class="s1-source-code s1-course-src-pre">${escapeHtml(numbered)}</pre>
        `;
        panel.querySelector?.('#s1-course-src-rel')?.addEventListener('change', e => {
          void openCourseSource(filename, e.target.value);
        });
      } catch (err) {
        if (!isCurrent(ctx)) return;
        panel.innerHTML = `<div class="s1-course-src-head"><strong>${escapeHtml(filename)}</strong></div><p class="s1-status-bad" style="margin:8px 0">读取失败：${escapeHtml(err.message || err)}</p>`;
      }
    }

    function setLayoutMode(mode) {
      state.mediaEpoch++;
      const next = mode === 'video' && isCourseTrack() ? 'video' : 'code';
      state.layoutMode = next;
      const root = $('s1-code-root');
      if (root?.classList?.toggle) root.classList.toggle('is-video-layout', next === 'video');
      if (doc.body?.classList?.toggle) doc.body.classList.toggle('s1-layout-video', next === 'video');
      const srcStage = $('s1-source-stage');
      const mediaEl = $('s1-media-stage');
      const midDrawers = $('s1-mid-drawers');
      const treeZone = $('s1-sidebar-tree-zone');
      const courseSelectWrap = $('s1-course-select-wrap');
      const toggleBtn = $('s1-layout-toggle-btn');
      const scrollTopBtn = $('s1-scroll-top-btn');
      const courseMode = isCourseTrack();
      const isVideo = courseMode && next === 'video';
      if (srcStage) srcStage.hidden = courseMode;
      if (courseMode) clearSourceStageDom();
      if (mediaEl) mediaEl.hidden = !isVideo;
      if (midDrawers) midDrawers.hidden = courseMode;
      if (treeZone) treeZone.hidden = !courseMode;
      if (courseSelectWrap) courseSelectWrap.hidden = true;
      if (scrollTopBtn) scrollTopBtn.hidden = !isVideo;
      syncRightPane();
      if (toggleBtn) {
        toggleBtn.hidden = !courseMode;
        toggleBtn.textContent = next === 'video' ? '切换到讲练布局' : '切换到视频布局';
      }
      if (isVideo) {
        void syncMediaStage();
      } else {
        mediaStage?.destroy?.();
        syncRightPane();
      }
    }

    async function openIngestModal(lectureId = '', ctx = navigationContext()) {
      if (!ingestModal || !isCurrent(ctx)) return;
      await loadTracks();
      if (!isCurrent(ctx)) return;
      await ingestModal.open({ tracks: state.tracks, trackId: ctx.track, lectureId });
    }

    function invalidateTrackAssets(tid) {
      state.assetEpochs.set(tid, (state.assetEpochs.get(tid) || 0) + 1);
      state.trackAssets.delete(tid);
      state.mediaEpoch++;
    }

    async function loadTrackAssetsMeta(tid) {
      if (!tid || tid === 'studyone-code') return [];
      const epoch = state.assetEpochs.get(tid) || 0;
      try {
        const res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(tid)}/assets`);
        const list = Array.isArray(res?.assets) ? res.assets : [];
        if (epoch !== (state.assetEpochs.get(tid) || 0)) return [];
        state.trackAssets.set(tid, list);
        return list;
      } catch {
        return [];
      }
    }

    async function loadLectureFramework(tid, lecId, publishedVersion) {
      if (!tid || !lecId || !publishedVersion) return null;
      const key = `${tid}|${lecId}|${publishedVersion}`;
      if (state.frameworkCache.has(key)) return state.frameworkCache.get(key);
      try {
        const qs = new URLSearchParams({ version: publishedVersion });
        const fw = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(tid)}/lectures/${encodeURIComponent(lecId)}/framework?${qs.toString()}`);
        state.frameworkCache.set(key, fw);
        return fw;
      } catch {
        return null;
      }
    }

    async function syncMediaStage() {
      const mediaEpoch = ++state.mediaEpoch;
      const ctx = navigationContext();
      const container = $('s1-media-stage');
      if (!container || !mediaStage) return;
      if (!isCourseTrack() || state.layoutMode !== 'video') {
        mediaStage.destroy();
        return;
      }
      const course = state.courses[state.currentCourse];
      const session = state.activeSession;
      if (!course || !session) {
        mediaStage.destroy();
        return;
      }
      const lecId = session.lec_id || (state.skillGraph?.nodes || []).find(n => n.course_id === state.currentCourse)?.lec_id || '';
      const pubVer = session.published_version || (state.skillGraph?.nodes || []).find(n => n.course_id === state.currentCourse)?.published_version || '';
      const cached = state.trackAssets.get(ctx.track);
      const neededIds = [course.video_asset_id, course.pdf_asset_id, ...(course.pdf_asset_ids || [])].filter(Boolean);
      const needsAssets = !cached || neededIds.some(id => !cached.some(a => a.asset_id === id));
      const [fw, assets] = await Promise.all([
        loadLectureFramework(ctx.track, lecId, pubVer),
        needsAssets ? loadTrackAssetsMeta(ctx.track) : Promise.resolve(cached),
      ]);
      if (!isCurrent(ctx) || mediaEpoch !== state.mediaEpoch || state.activeSession !== session || state.layoutMode !== 'video') return;
      const videoAsset = course.video_asset_id
        ? (assets || []).find(a => a.asset_id === course.video_asset_id) || null
        : null;
      const pdfAssets = (assets || []).filter(a => a.kind === 'pdf');
      mediaStage.render(container, {
        trackId: ctx.track,
        course,
        session,
        framework: fw,
        videoAsset,
        pdfAssets,
        slidesHost: $('s1-slides-panel'),
        externalRightTabs: true,
        activeExerciseId: state.activeExerciseId,
      });
      syncRightPane();
    }

    function renderActiveExerciseBar() {
      const bar = $('s1-active-exercise-bar');
      if (!bar) return;
      if (!isCourseTrack() || !state.activeExerciseId) {
        bar.hidden = true;
        bar.innerHTML = '';
        return;
      }
      const ex = (state.activeSession?.exercises || []).find(e => e.exercise_id === state.activeExerciseId);
      if (!ex) {
        bar.hidden = true;
        bar.innerHTML = '';
        return;
      }
      bar.hidden = false;
      const optsHtml = Array.isArray(ex.options) && ex.options.length
        ? `<div class="s1-opt-pills">${ex.options.map(opt =>
          `<button type="button" class="s1-btn s1-btn-sm" data-active-ex-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`
        ).join('')}</div>`
        : '';
      const srcFiles = [];
      const srcSeen = new Set();
      const srcRe = /\b([A-Za-z_][A-Za-z0-9_.-]{0,60}\.(?:java|py|c|cpp|h|hpp|js|ts|cs|go|rs|sql))\b/g;
      let sm;
      while ((sm = srcRe.exec(String(ex.prompt || ''))) !== null) {
        const k = sm[1].toLowerCase();
        if (!srcSeen.has(k)) { srcSeen.add(k); srcFiles.push(sm[1]); }
      }
      const srcRow = srcFiles.length
        ? `<div class="s1-ex-source-row">${srcFiles.map(fn =>
          `<button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-active-ex-src="${escapeHtml(fn)}">查看源码：${escapeHtml(fn)}</button>`
        ).join('')}</div>`
        : '';
      bar.innerHTML = `
        <div class="s1-active-ex-main">
          <div class="s1-active-ex-head">
            <strong>随堂练习</strong>
            <button type="button" class="s1-btn s1-btn-sm" id="s1-clear-exercise-btn">收起题目</button>
          </div>
          <div class="s1-active-ex-prompt s1-md-body">${renderTutorMarkdown(ex.prompt)}</div>
          ${srcRow}
          ${optsHtml}
        </div>`;
      bar.querySelectorAll?.('[data-active-ex-src]')?.forEach(btn => {
        btn.addEventListener('click', () => void openCourseSource(btn.dataset.activeExSrc));
      });
      bar.querySelector?.('#s1-clear-exercise-btn')?.addEventListener?.('click', () => {
        state.activeExerciseId = null;
        setStatus('s1-chat-stat', '');
        renderActiveExerciseBar();
        void syncMediaStage();
      });
      bar.querySelectorAll?.('[data-active-ex-opt]')?.forEach(btn => {
        btn.addEventListener('click', () => {
          const input = $('s1-answer');
          if (!input) return;
          const chosen = btn.dataset.activeExOpt || '';
          input.value = `${chosen}\n理由：`;
          input.focus?.();
        });
      });
    }

    function openCurrentStepQuiz() {
      setRightPane('tutor', false);
      setStatus('s1-chat-stat', '');
      const session = state.activeSession;
      const steps = Array.isArray(session?.steps) ? session.steps : [];
      const curStep = steps[Number(session?.current_step_index || 0)] || null;
      const exercises = Array.isArray(session?.exercises) ? session.exercises : [];
      const stepEx = (curStep && exercises.find(e => e.step_id === curStep.id)) || exercises[0] || null;
      if (stepEx?.exercise_id) {
        state.activeExerciseId = stepEx.exercise_id;
        renderActiveExerciseBar();
        void syncMediaStage();
      }
      $('s1-answer')?.focus?.();
    }

    function selectExercise(ex, optionText) {
      if (!ex?.exercise_id) return;
      state.activeExerciseId = ex.exercise_id;
      setStatus('s1-chat-stat', '');
      const input = $('s1-answer');
      if (state.layoutMode === 'video') {
        setRightPane('tutor', false);
      }
      if (input && optionText) {
        input.value = `${optionText}\n理由：`;
        input.focus?.();
      } else if (input) {
        input.focus?.();
      }
      renderActiveExerciseBar();
      void syncMediaStage();
    }

    async function revealAnswer(exerciseId) {
      const ctx = navigationContext();
      const session = state.activeSession;
      if (!session || !isCourseTrack() || !exerciseId) return null;
      try {
        const res = await apiJson(`/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}/reveal-answer${trackQs()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ exercise_id: exerciseId, revision: session.revision }),
        });
        if (!isCurrent(ctx)) return null;
        if (res?.session) replaceSession(res.session);
        setStatus('s1-chat-stat', '已展开参考解析（本步已记为使用帮助）。', 's1-muted');
        return res;
      } catch (err) {
        if (!isCurrent(ctx)) return null;
        setStatus('s1-chat-stat', '展开解析失败：' + (err.message || err), 's1-status-bad');
        return null;
      }
    }

    async function jumpToStepIndex(nextIdx, autoPlay = false) {
      const ctx = navigationContext();
      const session = state.activeSession;
      if (!session || !Array.isArray(session.steps) || nextIdx < 0 || nextIdx >= session.steps.length) return null;
      if (nextIdx === Number(session.current_step_index || 0)) {
        if (autoPlay && Array.isArray(session.steps[nextIdx]?.video_span)) {
          mediaStage?.playAt?.(session.steps[nextIdx].video_span[0]);
        }
        return session;
      }
      try {
        const updated = await apiJson(`/api/workspaces/code/sessions${trackQs()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: session.session_id,
            revision: session.revision,
            current_step_index: nextIdx,
            ...(isCourseTrack() ? { track_id: state.currentTrack } : {}),
          }),
        });
        if (!isCurrent(ctx)) return null;
        state.activeExerciseId = null;
        setStatus('s1-chat-stat', '');
        replaceSession(updated);
        if (autoPlay && Array.isArray(updated.steps?.[nextIdx]?.video_span)) {
          mediaStage?.playAt?.(updated.steps[nextIdx].video_span[0]);
        }
        return updated;
      } catch (err) {
        if (!isCurrent(ctx)) return null;
        setStatus('s1-chat-stat', '切换步骤失败：' + (err.message || err), 's1-status-bad');
        return null;
      }
    }

    async function switchTrack(trackId, preferredCourseId = null, preferredSessionId = null) {
      const next = String(trackId || 'studyone-code').trim() || 'studyone-code';
      state.currentTrack = next;
      const ctx = beginNavigation();
      state.activeExerciseId = null;
      state.highlightedRef = '';
      state.activeSession = null;
      state.sessions = [];
      state.courses = {};
      state.skillGraph = null;
      state.currentCourse = '';
      state.catalogLoadError = '';
      setStatus('s1-chat-stat', '');
      renderTrackSelect();
      try {
        await refreshCoursesMeta(ctx);
      } catch (err) {
        if (!isCurrent(ctx)) return null;
        state.catalogLoadError = err.message || String(err);
        populateCourseSelect();
        renderCourseRoadmap();
        renderSkillSidebar();
        setLayoutMode(isCourseTrack() ? 'video' : 'code');
        syncEmptyCourseState();
        setStatus('s1-code-status', '课程目录加载失败：' + state.catalogLoadError, 's1-status-bad');
        return null;
      }
      if (!isCurrent(ctx)) return null;
      populateCourseSelect();
      renderCourseRoadmap();
      renderSkillSidebar();
      setLayoutMode(isCourseTrack() ? 'video' : 'code');
      const ids = Object.keys(state.courses);
      syncEmptyCourseState();
      const targetCourse = (preferredCourseId && state.courses[preferredCourseId])
        ? preferredCourseId
        : (next === 'studyone-code' && state.courses['D1/main'] ? 'D1/main' : ids[0]);
      if (targetCourse) {
        const sel = $('s1-course-select');
        if (sel) sel.value = targetCourse;
        return loadCourseSessions(targetCourse, preferredSessionId);
      } else {
        state.currentCourse = '';
        renderCourseHeader();
        mediaStage?.destroy?.();
        setStatus('s1-code-status', isCourseTrack() ? '' : '未在 private-courses/tutor/modules/ 发现课程模块。');
      }
    }

    async function openNodeById(nodeId) {
      const ctx = navigationContext();
      const node = (state.skillGraph?.nodes || []).find(n => n.id === nodeId);
      const cid = node?.course_id || (nodeId === 'D1' ? 'D1/main' : `node/${nodeId}`);
      if (!state.courses[cid]) {
        try {
          await refreshCoursesMeta(ctx);
        } catch (err) {
          if (!isCurrent(ctx)) return;
          state.catalogLoadError = err.message || String(err);
          syncCatalogErrorUi();
          setStatus('s1-code-status', '课程目录刷新失败：' + state.catalogLoadError, 's1-status-bad');
          return;
        }
        if (!isCurrent(ctx)) return;
        populateCourseSelect();
      }
      if (!state.courses[cid]) {
        setStatus('s1-code-status', `未找到节点 ${nodeId} 对应的课程`, 's1-status-bad');
        return;
      }
      const sel = $('s1-course-select');
      if (sel) sel.value = cid;
      await loadCourseSessions(cid);
    }

    function populateCourseSelect() {
      const courseSelect = $('s1-course-select');
      if (!courseSelect) return;
      const ids = Object.keys(state.courses);
      courseSelect.innerHTML = ids.map(id =>
        `<option value="${escapeHtml(id)}">${escapeHtml(state.courses[id].title || id)}</option>`).join('');
      if (state.currentCourse && state.courses[state.currentCourse]) {
        courseSelect.value = state.currentCourse;
      }
    }

    function renderOutlineAndStepper() {
      const session = state.activeSession;
      const course = state.courses[state.currentCourse];
      const steps = session?.steps || course?.steps || [];
      const curIdx = Number(session?.current_step_index ?? course?.default_step_index ?? 0);
      const doneSet = new Set(session?.completed_steps || []);

      const badge = $('s1-step-badge');
      if (badge) badge.textContent = `${doneSet.size}/${steps.length} 步`;

      // Pending exploration outline card
      const outlineCard = $('s1-outline-card');
      const outlineList = $('s1-outline-list');
      if (outlineCard) {
        const pending = session?.outline_status === 'pending';
        outlineCard.hidden = !pending;
        if (pending && outlineList) {
          outlineList.innerHTML = steps.map(s =>
            `<li><strong>${escapeHtml(s.title)}</strong> — <span class="s1-muted">${escapeHtml(s.goal || '')}</span></li>`
          ).join('');
        }
      }

      // Ordered Stepper
      const stepper = $('s1-stepper');
      if (!stepper) return;
      if (!steps.length) {
        stepper.innerHTML = '<li class="s1-muted">该课程暂无分步链路</li>';
        return;
      }
      let prevPhase = '';
      stepper.innerHTML = steps.map((step, idx) => {
        const isDone = doneSet.has(step.id);
        const isCur = idx === curIdx;
        const cls = isCur ? 'is-current' : (isDone ? 'is-done' : 'is-todo');
        const icon = isDone ? '✅' : (isCur ? '▶' : '○');
        const boundary = (prevPhase === 'frontend' && (step.phase === 'boundary' || step.phase === 'backend'))
          ? '<li class="s1-step-boundary">════ 前后端分界线 ════</li>'
          : '';
        prevPhase = step.phase || '';
        const primaryRef = (step.refs || [])[0] || '';
        return `${boundary}<li>
          <button type="button" class="s1-step-row ${cls}" data-step-idx="${idx}" data-step-ref="${escapeHtml(primaryRef)}" title="${escapeHtml(step.goal || '')}">
            <span class="s1-step-icon">${icon}</span>
            <span>${idx + 1}. ${escapeHtml(step.title)}${isCur ? ' <small class="s1-muted">← 当前</small>' : ''}</span>
          </button>
        </li>`;
      }).join('');

      stepper.querySelectorAll?.('[data-step-ref]').forEach(btn => {
        btn.addEventListener('click', () => {
          const ref = btn.dataset.stepRef;
          if (ref) void focusSourceRef(ref);
        });
      });
    }

    function renderCourseHeader() {
      const course = state.courses[state.currentCourse];
      const fields = course?.fields || {};
      const session = state.activeSession;
      const steps = session?.steps || course?.steps || [];
      const curIdx = Number(session?.current_step_index ?? course?.default_step_index ?? 0);
      const curStep = steps[curIdx] || null;
      const pending = session?.outline_status === 'pending';

      if ($('s1-code-title')) $('s1-code-title').textContent = course?.title || (isCourseTrack() ? currentTrackTitle() || '课程与知识学习' : '请选择学习模块');
      if ($('s1-code-state')) {
        if (pending) {
          $('s1-code-state').textContent = '待确认提纲 · ';
        } else if (curStep && steps.length) {
          $('s1-code-state').textContent = `第 ${curIdx + 1} / ${steps.length} 个知识点：${curStep.title}`;
        } else {
          $('s1-code-state').textContent = fields['课程状态'] ? `${fields['课程状态']} · ` : '';
        }
      }
      if ($('s1-code-goal')) {
        $('s1-code-goal').textContent = (!pending && curStep && steps.length) ? '' : (curStep?.goal || fields['本课目标'] || '');
      }

      const nextQ = session?.next_question || fields['待回答的问题或待交任务'] || fields['下一步'] || '';
      if ($('s1-code-question')) $('s1-code-question').textContent = nextQ;
      const qRow = $('s1-code-question-row');
      if (qRow) {
        const hasTurns = Array.isArray(session?.turns) && session.turns.length > 0;
        qRow.hidden = isCourseTrack() || hasTurns || !nextQ;
      }

      const exportLink = $('s1-export-md');
      if (exportLink) {
        if (session?.session_id) {
          exportLink.href = `/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}/export-markdown${trackQs()}`;
          exportLink.removeAttribute('aria-disabled');
        } else {
          exportLink.href = '#';
          exportLink.setAttribute('aria-disabled', 'true');
        }
      }

      const reviewEl = $('s1-review-dates');
      if (reviewEl) {
        const dates = Array.isArray(session?.review_dates) && session.review_dates.length ? session.review_dates : [];
        reviewEl.hidden = dates.length === 0;
        reviewEl.textContent = dates.length ? ('复测：' + dates.join(' · ')) : '';
      }

      const stepperTitle = $('s1-stepper-title');
      if (stepperTitle) {
        const doneCount = (session?.completed_steps || []).length;
        stepperTitle.textContent = `本课步骤 (${doneCount}/${steps.length})`;
      }

      const ckBtn = $('s1-start-checkpoint-btn');
      const llmBtn = $('s1-start-llm-btn');
      if (ckBtn) ckBtn.disabled = pending || state.inFlight;
      if (llmBtn) llmBtn.disabled = pending || state.inFlight;

      renderOutlineAndStepper();
      renderSkillSidebar();
      renderSupplementVideoTrigger();
    }

    let ytSupPlayer = null;
    const ytSupCache = new Map();
    let ytSupOpen = false;
    let ytSupEditing = false;

    function destroySupplementPlayer() {
      if (ytSupPlayer) {
        try { ytSupPlayer.destroy?.(); } catch { /* ignore */ }
        ytSupPlayer = null;
      }
    }

    function renderSupplementStage() {
      const stage = $('s1-yt-supplement-stage');
      if (!stage) return;
      const cid = state.currentCourse || '';
      if (isCourseTrack() || !cid || !ytSupOpen) {
        destroySupplementPlayer();
        stage.hidden = true;
        stage.innerHTML = '';
        return;
      }
      const rec = ytSupCache.get(cid) || null;
      stage.hidden = false;
      if (!rec || ytSupEditing) {
        destroySupplementPlayer();
        stage.innerHTML = `
          <div class="s1-yt-sup-bar">
            <strong>拓展视频（YouTube）</strong>
            <button type="button" class="s1-btn s1-btn-sm" data-yt-sup-close>收起</button>
          </div>
          <div class="s1-yt-sup-form">
            <input type="url" data-yt-sup-input placeholder="粘贴 YouTube 视频链接…" value="${escapeHtml(rec?.canonical_url || '')}">
            <button type="button" class="s1-btn s1-btn-primary s1-btn-sm" data-yt-sup-save>保存并观看</button>
            ${rec ? '<button type="button" class="s1-btn s1-btn-sm" data-yt-sup-remove>移除链接</button>' : ''}
          </div>
          <p class="s1-muted s1-inline-status" data-yt-sup-stat role="status"></p>
        `;
        stage.querySelector('[data-yt-sup-close]')?.addEventListener('click', () => {
          ytSupOpen = false;
          ytSupEditing = false;
          renderSupplementStage();
          renderSupplementVideoTrigger();
        });
        stage.querySelector('[data-yt-sup-save]')?.addEventListener('click', async () => {
          const url = String(stage.querySelector('[data-yt-sup-input]')?.value || '').trim();
          const stat = stage.querySelector('[data-yt-sup-stat]');
          if (!url) {
            if (stat) stat.textContent = '请输入有效的 YouTube 链接';
            return;
          }
          try {
            const data = await apiJson('/api/workspaces/code/youtube/supplement', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ course_id: cid, url }),
            });
            ytSupCache.set(cid, data.supplement || null);
            ytSupEditing = false;
            renderSupplementStage();
            renderSupplementVideoTrigger();
          } catch (err) {
            if (stat) stat.textContent = err.message || '保存失败';
          }
        });
        stage.querySelector('[data-yt-sup-remove]')?.addEventListener('click', async () => {
          try {
            await apiJson('/api/workspaces/code/youtube/supplement', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ course_id: cid, remove: true }),
            });
            ytSupCache.set(cid, null);
            ytSupOpen = false;
            ytSupEditing = false;
            renderSupplementStage();
            renderSupplementVideoTrigger();
          } catch { /* ignore */ }
        });
        return;
      }
      stage.innerHTML = `
        <div class="s1-yt-sup-bar">
          <strong>${escapeHtml(rec.title || '拓展视频')}</strong>
          <span>
            <button type="button" class="s1-btn s1-btn-sm" data-yt-sup-edit>更换链接</button>
            <button type="button" class="s1-btn s1-btn-sm" data-yt-sup-close>收起视频</button>
          </span>
        </div>
        <div data-yt-sup-player></div>
      `;
      stage.querySelector('[data-yt-sup-edit]')?.addEventListener('click', () => {
        ytSupEditing = true;
        renderSupplementStage();
      });
      stage.querySelector('[data-yt-sup-close]')?.addEventListener('click', () => {
        ytSupOpen = false;
        renderSupplementStage();
        renderSupplementVideoTrigger();
      });
      const host = stage.querySelector('[data-yt-sup-player]');
      if (host && global.StudyOnePlayer?.createYouTubePlayer) {
        destroySupplementPlayer();
        ytSupPlayer = global.StudyOnePlayer.createYouTubePlayer({});
        ytSupPlayer.mount(host, rec);
      }
    }

    function renderSupplementVideoTrigger() {
      const btn = $('s1-yt-supplement-link');
      if (!btn) return;
      const cid = state.currentCourse || '';
      if (isCourseTrack() || !cid) {
        btn.hidden = true;
        ytSupOpen = false;
        renderSupplementStage();
        return;
      }
      btn.hidden = false;
      const rec = ytSupCache.get(cid);
      btn.textContent = ytSupOpen ? '收起拓展视频' : (rec ? '观看拓展视频' : '拓展视频');
      if (!ytSupCache.has(cid)) {
        ytSupCache.set(cid, null);
        void apiJson(`/api/workspaces/code/youtube/supplement?course=${encodeURIComponent(cid)}`)
          .then(data => {
            ytSupCache.set(cid, data?.supplement || null);
            if (state.currentCourse === cid && $('s1-yt-supplement-link')) {
              $('s1-yt-supplement-link').textContent = ytSupOpen ? '收起拓展视频' : (data?.supplement ? '观看拓展视频' : '拓展视频');
            }
          })
          .catch(() => {});
      }
      if (!btn.dataset.ytSupBound) {
        btn.dataset.ytSupBound = '1';
        btn.addEventListener('click', () => {
          ytSupOpen = !ytSupOpen;
          ytSupEditing = false;
          renderSupplementStage();
          renderSupplementVideoTrigger();
        });
      }
    }

    function getTurnSourceRefs() {
      const course = state.courses[state.currentCourse];
      const session = state.activeSession;
      const allSources = Array.isArray(course?.sources) ? course.sources : [];
      const steps = session?.steps || course?.steps || [];
      const curIdx = Number(session?.current_step_index ?? course?.default_step_index ?? 0);
      const curStep = steps[curIdx] || null;

      const active = [];
      const seen = new Set();
      const pushRef = ref => {
        const clean = String(ref || '').trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        active.push(clean);
      };

      // 1. Refs declared by the current step (preserve fixed order!)
      if (Array.isArray(curStep?.refs)) {
        curStep.refs.forEach(pushRef);
      }

      // 2. Refs cited by the latest Tutor reply
      const turns = Array.isArray(session?.turns) ? session.turns : [];
      for (let i = turns.length - 1; i >= 0; i--) {
        if (turns[i]?.role === 'assistant') {
          extractRefsFromMarkdown(turns[i].text).forEach(pushRef);
          break;
        }
      }

      // 3. Only append explicitly selected ref if it is not already in the natural order
      if (state.highlightedRef) pushRef(state.highlightedRef);

      // 4. Fallback: at most 1 entry source if current step has none
      if (!active.length && allSources.length) {
        pushRef(allSources[0]);
      }

      const extra = allSources.filter(r => !seen.has(r));
      return { active, extra };
    }

    function renderSourceRefs() {
      const listEl = $('s1-source-list');
      const tabsEl = $('s1-source-tabs');
      const refreshBtn = $('s1-source-refresh-btn');
      const extraDetails = $('s1-extra-sources-details');
      const extraTitle = $('s1-extra-sources-title');
      const extraList = $('s1-extra-sources-list');
      if (!listEl) return;

      const { active, extra } = getTurnSourceRefs();
      const selectedRef = (state.highlightedRef && active.includes(state.highlightedRef))
        ? state.highlightedRef
        : (active[0] || '');

      if (tabsEl) {
        tabsEl.innerHTML = active.map(ref => {
          const isSel = ref === selectedRef;
          return `<button type="button" class="s1-source-tab${isSel ? ' is-active' : ''}" role="tab" aria-selected="${isSel ? 'true' : 'false'}" data-tab-ref="${escapeHtml(ref)}">${escapeHtml(ref)}</button>`;
        }).join('');
        tabsEl.querySelectorAll?.('[data-tab-ref]').forEach(btn => {
          btn.addEventListener('click', () => void focusSourceRef(btn.dataset.tabRef));
        });
      }

      if (refreshBtn) {
        refreshBtn.hidden = !selectedRef;
        refreshBtn.dataset.ref = selectedRef;
      }

      if (!selectedRef) {
        listEl.innerHTML = '';
      } else {
        const cached = state.sourceCache.get(`${state.currentCourse}|${selectedRef}`);
        const staleHtml = cached?.stale ? '<div class="s1-source-stale-bar">源码已变化，请核对定位</div>' : '';
        if (cached) {
          const numbered = cached.lines
            .map((line, i) => `${String(cached.start + i).padStart(4, ' ')}  ${line}`)
            .join('\n');
          listEl.innerHTML = `<div class="s1-source-item is-highlight" data-source-ref="${escapeHtml(selectedRef)}">
            ${staleHtml}
            <pre class="s1-source-code">${escapeHtml(numbered)}</pre>
          </div>`;
        } else {
          listEl.innerHTML = `<div class="s1-source-item" data-source-ref="${escapeHtml(selectedRef)}">
            <div class="s1-source-empty">
              <span>${escapeHtml(selectedRef)}</span>
              <button type="button" class="s1-btn s1-btn-sm" data-load-ref="${escapeHtml(selectedRef)}">加载源码</button>
            </div>
          </div>`;
          listEl.querySelectorAll?.('[data-load-ref]').forEach(btn => {
            btn.addEventListener('click', () => void focusSourceRef(btn.dataset.loadRef));
          });
        }
      }

      if (extraDetails && extraList) {
        extraDetails.hidden = extra.length === 0;
        if (extraTitle) extraTitle.textContent = `本课其余源码 (${extra.length})`;
        extraList.innerHTML = extra.map(ref =>
          `<button type="button" class="s1-extra-ref-btn" data-extra-ref="${escapeHtml(ref)}">${escapeHtml(ref)}</button>`
        ).join('');
        extraList.querySelectorAll?.('[data-extra-ref]').forEach(btn => {
          btn.addEventListener('click', () => void focusSourceRef(btn.dataset.extraRef));
        });
      }
    }

    function ensureCurrentTurnSourceLoaded() {
      const { active } = getTurnSourceRefs();
      const target = (state.highlightedRef && active.includes(state.highlightedRef))
        ? state.highlightedRef
        : (active[0] || '');
      if (!target) return;
      state.highlightedRef = target;
      const key = `${state.currentCourse}|${target}`;
      if (!state.sourceCache.has(key)) {
        void loadSource(target);
      } else {
        renderSourceRefs();
      }
    }

    async function focusSourceRef(ref) {
      state.highlightedRef = ref;
      const excerpt = await loadSource(ref);
      const midPanel = doc.querySelector?.('.s1-panel-mid');
      if (midPanel) midPanel.scrollTop = 0;
      return excerpt;
    }

    async function loadSource(ref) {
      const ctx = navigationContext();
      const key = `${state.currentCourse}|${ref}`;
      const prior = state.sourceCache.get(key);
      const qs = new URLSearchParams({ course: state.currentCourse, ref });
      if (prior?.content_sha) qs.set('content_sha', prior.content_sha);
      try {
        const excerpt = await apiJson('/api/workspaces/code/source?' + qs.toString());
        if (!isCurrent(ctx)) return null;
        state.sourceCache.set(key, excerpt);
        state.highlightedRef = ref;
        setStatus('s1-source-status', '');
        renderSourceRefs();
        return excerpt;
      } catch (err) {
        if (!isCurrent(ctx)) return null;
        setStatus('s1-source-status', '读取源码失败：' + (err.message || err), 's1-status-bad');
        return null;
      }
    }

    function renderSessionsList() {
      const listEl = $('s1-session-list');
      const topicForm = $('s1-topic-form');
      if (!listEl) return;
      if (!state.sessions.length) {
        listEl.innerHTML = '';
        return;
      }
      const options = state.sessions.map(row => {
        const active = state.activeSession?.session_id === row.session_id;
        return `<option value="${escapeHtml(row.session_id)}"${active ? ' selected' : ''}>${escapeHtml(row.topic_id)}</option>`;
      }).join('');
      listEl.innerHTML = `
        <label class="s1-session-picker">
          <span class="s1-muted">会话</span>
          <select id="s1-session-select" aria-label="切换专题会话">
            ${options}
            <option value="__new__">新建专题…</option>
          </select>
        </label>
      `;
      const sel = listEl.querySelector?.('#s1-session-select');
      sel?.addEventListener('change', () => {
        if (sel.value === '__new__') {
          if (topicForm) topicForm.hidden = false;
          $('s1-topic-input')?.focus?.();
          return;
        }
        if (topicForm) topicForm.hidden = true;
        const found = state.sessions.find(s => s.session_id === sel.value);
        if (found) selectSession(found);
      });
    }

    function renderTurnsAndHelp() {
      const session = state.activeSession;
      const turnsEl = $('s1-turns');
      const helpBox = $('s1-help-menu');
      const helpOpts = $('s1-help-options');
      const exBox = $('s1-exercise-options');
      const exList = $('s1-exercise-options-list');
      if (!session || !turnsEl) return;

      const turns = Array.isArray(session.turns) ? session.turns : [];
      const startBar = $('s1-start-bar');
      const pending = session.outline_status === 'pending';
      if (startBar) startBar.hidden = (!turns.length && !pending);

      if (!turns.length) {
        if (pending) {
          turnsEl.innerHTML = `<div class="s1-turn s1-turn-assistant"><p class="s1-muted" style="margin:0">请先在左侧确认教学提纲。</p></div>`;
        } else {
          const hasProgress = Number(session.current_step_index || 0) > 0
            || (Array.isArray(session.completed_steps) && session.completed_steps.length > 0)
            || Boolean(session.draft && String(session.draft).trim());
          const primaryMode = hasProgress ? 'checkpoint' : 'llm';
          const primaryLabel = hasProgress ? '从上次进度继续' : '开始讲解这一步';
          const secondaryMode = hasProgress ? 'llm' : 'checkpoint';
          const secondaryLabel = hasProgress ? '从头讲解' : '从上次进度继续';
          turnsEl.innerHTML = `
            <div class="s1-tutor-empty">
              <button type="button" class="s1-btn s1-btn-primary" data-empty-start="${primaryMode}" ${state.inFlight ? 'disabled' : ''}>${primaryLabel}</button>
              <button type="button" class="s1-text-link" data-empty-start="${secondaryMode}" ${state.inFlight ? 'disabled' : ''}>${secondaryLabel}</button>
            </div>
          `;
          turnsEl.querySelectorAll?.('[data-empty-start]')?.forEach(btn => {
            btn.addEventListener('click', () => void startLesson(btn.dataset.emptyStart));
          });
        }
      } else {
        const citedLookup = [];
        turnsEl.innerHTML = turns.map(turn => {
          const isUser = turn.role === 'user';
          const badge = isUser
            ? (turn.help_choice ? `使用帮助 #${escapeHtml(turn.help_choice)}` : '独立作答')
            : (turn.step_advanced ? '导师反馈 · 已完成 <span class="s1-turn-check-ok">✓</span>' : (turn.kind === 'lesson_intro' ? '本步导学' : '导师反馈'));
          const bodyHtml = isUser
            ? `<div style="white-space:pre-wrap">${escapeHtml(turn.text)}</div>`
            : `<div class="s1-md-body">${renderTutorMarkdown(turn.text)}</div>`;
          const citeList = !isUser && Array.isArray(turn.cited_evidence) ? turn.cited_evidence : [];
          const citeHtml = citeList.length
            ? `<div class="s1-cite-row">${citeList.map(ev => {
              const ci = citedLookup.length;
              citedLookup.push(ev);
              return `<button type="button" class="s1-cite-pill" data-cite-idx="${ci}">${escapeHtml(ev.label || ev.evidence_id)}</button>`;
            }).join('')}</div>`
            : '';
          return `<div class="s1-turn ${isUser ? 's1-turn-user' : 's1-turn-assistant'}">
            <div class="s1-turn-meta"><strong>${isUser ? '我' : 'StudyOne Tutor'}</strong><span>${badge}</span></div>
            ${bodyHtml}
            ${citeHtml}
          </div>`;
        }).join('');
        turnsEl.querySelectorAll?.('[data-jump-ref]').forEach(btn => {
          btn.addEventListener('click', () => void focusSourceRef(btn.dataset.jumpRef));
        });
        turnsEl.querySelectorAll?.('[data-cite-idx]').forEach(btn => {
          btn.addEventListener('click', () => {
            const ev = citedLookup[Number(btn.dataset.citeIdx)];
            if (ev) {
              if (state.layoutMode !== 'video' && isCourseTrack()) setLayoutMode('video');
              if (ev.kind === 'slide') setRightPane('slides', false);
              mediaStage?.jumpToEvidence?.(ev);
            }
          });
        });
        turnsEl.scrollTop = turnsEl.scrollHeight;
      }

      if (state.lastTutorError) {
        const errInfo = state.lastTutorError;
        const errRow = doc.createElement?.('div');
        if (errRow) {
          errRow.className = 's1-tutor-inline-error';
          errRow.setAttribute?.('role', 'alert');
          errRow.innerHTML = `<span class="s1-status-bad">${escapeHtml(errInfo.errorText)}</span>
            <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" id="s1-tutor-retry-btn">重试</button>`;
          errRow.querySelector?.('#s1-tutor-retry-btn')?.addEventListener('click', () => {
            state.lastTutorError = null;
            if (errInfo.kind === 'start') void startLesson(errInfo.mode);
            else void submitAnswer(errInfo.messageOverride);
          });
          turnsEl.appendChild?.(errRow);
          turnsEl.scrollTop = turnsEl.scrollHeight;
        }
      }

      // Exercise multiple-choice quick options
      const opts = Array.isArray(session.exercise_options) ? session.exercise_options : [];
      if (exBox && exList) {
        exBox.hidden = opts.length === 0;
        exList.innerHTML = opts.map(opt =>
          `<button type="button" class="s1-btn s1-btn-sm" data-pick-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`
        ).join('');
        exList.querySelectorAll?.('[data-pick-opt]').forEach(btn => {
          btn.addEventListener('click', () => {
            const input = $('s1-answer');
            if (!input) return;
            const chosen = btn.dataset.pickOpt;
            input.value = input.value.trim() ? `${chosen}\n理由：${input.value}` : `${chosen}\n理由：`;
            input.focus?.();
          });
        });
      }

      const menu = Array.isArray(session.help_menu) ? session.help_menu : [];
      if (helpBox && helpOpts) {
        helpBox.hidden = menu.length === 0;
        helpOpts.innerHTML = menu.map((label, idx) => {
          const num = idx + 1;
          const pressed = state.selectedHelp === num;
          return `<button type="button" class="s1-btn s1-btn-sm s1-help-opt" data-help-num="${num}" aria-pressed="${pressed ? 'true' : 'false'}">${num}. ${escapeHtml(label)}</button>`;
        }).join('');
        helpOpts.querySelectorAll?.('[data-help-num]').forEach(btn => {
          btn.addEventListener('click', () => {
            const num = Number(btn.dataset.helpNum);
            state.selectedHelp = state.selectedHelp === num ? null : num;
            renderTurnsAndHelp();
            const input = $('s1-answer');
            if (state.selectedHelp && input && !input.value.trim()) {
              input.value = `我选择帮助 ${num}：${menu[num - 1]}`;
            }
          });
        });
      }
    }

    function updateLegacyBrowserBanner() {
      const box = $('s1-legacy-browser-box');
      if (!box) return;
      const oldHist = legacyBrowserHistory(state.currentCourse);
      box.hidden = !oldHist || !state.activeSession;
      const copy = $('s1-legacy-browser-copy');
      if (copy && oldHist) {
        copy.textContent = `检测到浏览器保存的 ${oldHist.length / 2} 轮旧版练习，可复制到当前会话。`;
      }
    }

    async function selectSession(session, markAccess = true) {
      const ctx = beginNavigation();
      state.activeSession = session;
      state.selectedHelp = null;
      state.highlightedRef = '';
      state.activeExerciseId = null;
      state.lastTutorError = null;
      setStatus('s1-chat-stat', '');
      const input = $('s1-answer');
      if (input) {
        const localDraft = storageGet(draftStorageKey(session.session_id));
        input.value = localDraft ?? session.draft ?? '';
      }
      renderSessionsList();
      renderCourseHeader();
      renderCourseRoadmap();
      renderTurnsAndHelp();
      renderActiveExerciseBar();
      if (isCourseTrack()) {
        if (state.layoutMode === 'video') void syncMediaStage();
      } else {
        renderSourceRefs();
        ensureCurrentTurnSourceLoaded();
        updateLegacyBrowserBanner();
      }
      if (markAccess) {
        try {
          const latest = await apiJson(`/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}${trackQs({}, ctx.track)}`);
          if (!isCurrent(ctx)) return null;
          // The access read does not change revisions. Do not roll back a save
          // which completed while this request was in flight.
          if (latest.session_id === session.session_id && Number(latest.revision) > Number(state.activeSession?.revision)) {
            replaceSession(latest);
          }
        } catch { /* Session lists still work with older servers; access recording is best effort. */ }
      }
      return isCurrent(ctx) ? state.activeSession : null;
    }

    async function loadCourseSessions(courseId, preferredSessionId = null) {
      const ctx = beginNavigation();
      state.currentCourse = courseId;
      state.activeSession = null;
      state.sessions = [];
      state.highlightedRef = '';
      setStatus('s1-code-status', '');
      const queryStr = isCourseTrack()
        ? trackQs({ course: courseId })
        : ('?course=' + encodeURIComponent(courseId));
      const data = await apiJson('/api/workspaces/code/sessions' + queryStr);
      if (!isCurrent(ctx)) return null;
      state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      let createdSession = false;
      if (!state.sessions.length) {
        const created = await apiJson('/api/workspaces/code/sessions' + trackQs({}, ctx.track), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            course_id: courseId,
            topic_id: 'main',
            ...(ctx.track !== 'studyone-code' ? { track_id: ctx.track } : {}),
          }),
        });
        if (!isCurrent(ctx)) return null;
        state.sessions = [created];
        createdSession = true;
      }
      const target = (preferredSessionId && state.sessions.find(s => s.session_id === preferredSessionId))
        || state.sessions[0];
      return selectSession(target, !createdSession);
    }

    async function createTopic(topicName) {
      const clean = String(topicName || '').trim();
      if (!clean) throw new Error('请输入专题名称（字母、数字、下划线或短横线）');
      const ctx = beginNavigation();
      const created = await apiJson('/api/workspaces/code/sessions' + trackQs(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          course_id: state.currentCourse,
          topic_id: clean,
          ...(isCourseTrack() ? { track_id: state.currentTrack } : {}),
        }),
      });
      if (!isCurrent(ctx)) return null;
      state.sessions = [created, ...state.sessions];
      await selectSession(created, false);
      return created;
    }

    async function confirmOutline() {
      const ctx = navigationContext();
      const session = state.activeSession;
      if (!session) return null;
      try {
        const updated = await apiJson(`/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}/confirm-outline`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: session.revision }),
        });
        if (!isCurrent(ctx)) return null;
        replaceSession(updated);
        setStatus('s1-chat-stat', '教学提纲已确认，现在可以点击开讲或直接作答。', 's1-status-ok');
        return updated;
      } catch (err) {
        if (!isCurrent(ctx)) return null;
        setStatus('s1-chat-stat', '确认提纲失败：' + (err.message || err), 's1-status-bad');
        return null;
      }
    }

    async function startLesson(mode = 'checkpoint') {
      let session = state.activeSession;
      if (!session || state.inFlight) return null;
      const run = { ...navigationContext(), taskId: null };
      const draftAtStart = $('s1-answer')?.value;
      const editAtStart = state.draftEdit;
      state.activeRun = run;
      clearDraftTimer();
      state.inFlight = true;
      state.lastTutorError = null;
      setGeneratingUi(true);
      renderTurnsAndHelp();
      setStatus('s1-chat-stat', mode === 'checkpoint' ? '正在载入上次进度…' : '正在准备本步讲解…');
      try {
        await waitForDraft(run);
        if (!isCurrent(run)) return null;
        session = state.activeSession;
        const submitted = await apiJson(`/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}/start${trackQs({}, run.track)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            revision: session.revision,
            config_revision: state.configRevision,
            ...(run.track !== 'studyone-code' ? { track_id: run.track } : {}),
          }),
        });
        run.taskId = submitted.task_id;
        if (state.activeRun === run) state.activeTaskId = run.taskId;
        if (run.cancelRequested) await cancelRun(run);
        if (!isCurrent(run)) return null;
        const detail = await pollTask(submitted.task_id, null, run);
        if (!isCurrent(run)) return null;
        if (detail.status === 'cancelled') {
          setStatus('s1-chat-stat', '已停止生成。', 's1-muted');
          return detail;
        }
        if (detail.status !== 'completed') {
          throw new Error(detail.error || `生成未完成 (${detail.status})`);
        }
        if (detail.result?.session) {
          replaceSession(detail.result.session);
        }
        setStatus('s1-chat-stat', submitted.reused ? '已同步进行中的讲解。' : '', 's1-status-ok');
        return detail;
      } catch (err) {
        if (!isCurrent(run)) return null;
        state.lastTutorError = { kind: 'start', mode, errorText: '讲解中断：' + (err.message || err) };
        setStatus('s1-chat-stat', '', 's1-muted');
        renderTurnsAndHelp();
        return null;
      } finally {
        if (isCurrent(run) && state.activeRun === run) {
          state.inFlight = false;
          state.activeTaskId = null;
          state.activeRun = null;
          setGeneratingUi(false);
          renderCourseHeader();
          renderTurnsAndHelp();
          if (!state.draftFailure && ($('s1-answer')?.value || state.draftEdit !== editAtStart || $('s1-answer')?.value !== draftAtStart)) scheduleDraft();
        }
      }
    }

    async function waitForDraft(ctx) {
      if (state.draftSave && isCurrent(state.draftSave.ctx)) await state.draftSave.promise;
      if (!isCurrent(ctx)) return;
      if (state.draftFailure && isCurrent(state.draftFailure.ctx)) throw state.draftFailure.error;
    }

    function saveDraftToServer() {
      const session = state.activeSession;
      const input = $('s1-answer');
      if (!session || !input || state.inFlight) return Promise.resolve(null);
      const ctx = navigationContext();
      const text = input.value;
      storageSet(draftStorageKey(session.session_id), text);
      const previous = state.draftSave && isCurrent(state.draftSave.ctx) ? state.draftSave.promise : null;
      const saving = { ctx, promise: null };
      saving.promise = (async () => {
        if (previous) await previous;
        if (!isCurrent(ctx) || state.inFlight) return null;
        // Read the revision only after earlier saves have settled.
        const revision = state.activeSession.revision;
        try {
          const updated = await apiJson('/api/workspaces/code/sessions' + trackQs({}, ctx.track), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              session_id: session.session_id,
              revision,
              draft: text,
              ...(ctx.track !== 'studyone-code' ? { track_id: ctx.track } : {}),
            }),
          });
          if (!isCurrent(ctx)) return updated;
          state.draftFailure = null;
          replaceSession(updated);
          setStatus('s1-chat-stat', '草稿已持久化保存。');
          return updated;
        } catch (err) {
          if (!isCurrent(ctx)) return null;
          state.draftFailure = { ctx, error: err };
          setStatus('s1-chat-stat', err.status === 409
            ? '会话在其他标签页有更新，草稿已保留；请重新打开会话后再提交。'
            : '草稿保存失败：' + (err.message || err), 's1-status-bad');
          return null;
        }
      })();
      state.draftSave = saving;
      return saving.promise;
    }

    function replaceSession(updated) {
      const prevStep = state.activeSession?.current_step_index;
      state.sessions = state.sessions.map(s => (s.session_id === updated.session_id ? updated : s));
      if (state.activeSession?.session_id === updated.session_id) {
        state.activeSession = updated;
        if (prevStep !== updated.current_step_index) {
          state.highlightedRef = '';
          state.activeExerciseId = null;
        }
      }
      renderSessionsList();
      renderCourseHeader();
      renderCourseRoadmap();
      renderTurnsAndHelp();
      renderActiveExerciseBar();
      if (isCourseTrack()) {
        if (state.layoutMode === 'video') return syncMediaStage();
      } else {
        renderSourceRefs();
        ensureCurrentTurnSourceLoaded();
      }
      return Promise.resolve();
    }

    async function replaceSessionAndSync(updated) {
      await replaceSession(updated);
    }

    async function importBrowserHistory() {
      const ctx = navigationContext();
      const session = state.activeSession;
      const hist = legacyBrowserHistory(state.currentCourse);
      if (!session || !hist) return null;
      const updated = await apiJson(`/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}/import-browser`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ history: hist }),
      });
      if (!isCurrent(ctx)) return null;
      replaceSession(updated);
      setStatus('s1-code-status', '已复制旧浏览器练习历史到当前持久化会话（原浏览器数据未改动）。', 's1-status-ok');
      return updated;
    }

    async function pollTask(taskId, onDelta, ctx = navigationContext()) {
      let cursor = 0;
      const trackSuffix = ctx.track !== 'studyone-code' ? `&track=${encodeURIComponent(ctx.track)}` : '';
      while (isCurrent(ctx)) {
        const detail = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}?workspace=code&cursor=${cursor}${trackSuffix}`);
        if (!isCurrent(ctx)) return { status: 'stale' };
        if (Array.isArray(detail.deltas) && detail.deltas.length) {
          cursor = detail.cursor ?? (cursor + detail.deltas.length);
          if (typeof onDelta === 'function') onDelta(detail.deltas.join(''));
        }
        if (detail.status !== 'queued' && detail.status !== 'running') {
          return detail;
        }
        await new Promise(resolve => global.setTimeout(resolve, 180));
      }
      return { status: 'stale' };
    }

    async function submitAnswer(messageOverride) {
      let session = state.activeSession;
      const input = $('s1-answer');
      const text = String(messageOverride ?? input?.value ?? '').trim();
      if (!session || !text || state.inFlight) return null;
      const run = { ...navigationContext(), taskId: null };
      const submittedInput = input?.value;
      const submittedEdit = state.draftEdit;
      const selectedHelp = state.selectedHelp;
      const exerciseId = state.activeExerciseId;
      state.activeRun = run;
      clearDraftTimer();
      state.inFlight = true;
      state.lastTutorError = null;
      setGeneratingUi(true);
      renderTurnsAndHelp();
      setStatus('s1-chat-stat', '正在生成回复…');
      const streamEl = $('s1-stream-preview');
      if (streamEl) { streamEl.hidden = false; streamEl.textContent = ''; }
      let streamed = '';
      try {
        await waitForDraft(run);
        if (!isCurrent(run)) return null;
        session = state.activeSession;
        const payload = {
          message: text,
          help_choice: selectedHelp,
          revision: session.revision,
          config_revision: state.configRevision,
        };
        if (run.track !== 'studyone-code') {
          payload.track_id = run.track;
          if (exerciseId) payload.exercise_id = exerciseId;
        }
        const submitted = await apiJson(`/api/workspaces/code/sessions/${encodeURIComponent(session.session_id)}/chat${trackQs({}, run.track)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        run.taskId = submitted.task_id;
        if (state.activeRun === run) state.activeTaskId = run.taskId;
        if (run.cancelRequested) await cancelRun(run);
        if (!isCurrent(run)) return null;
        const detail = await pollTask(submitted.task_id, chunk => {
          streamed += chunk;
          if (streamEl) streamEl.innerHTML = renderTutorMarkdown(streamed);
        }, run);
        if (!isCurrent(run)) return null;
        if (detail.status === 'cancelled') {
          setStatus('s1-chat-stat', '已停止生成。', 's1-muted');
          return detail;
        }
        if (detail.status === 'interrupted') {
          state.lastTutorError = { kind: 'chat', messageOverride, errorText: '讲解中断：服务重启导致本次任务中断' };
          setStatus('s1-chat-stat', '', 's1-muted');
          renderTurnsAndHelp();
          return detail;
        }
        if (detail.status !== 'completed') {
          throw new Error(detail.error || `任务未完成 (${detail.status})`);
        }
        const updatedSession = detail.result?.session;
        if (updatedSession) {
          const prevStepIdx = Number(session.current_step_index || 0);
          const prevDoneCount = (session.completed_steps || []).length;
          state.selectedHelp = null;
          const unchanged = state.draftEdit === submittedEdit && input?.value === submittedInput;
          if (input && unchanged && (messageOverride == null || text === String(submittedInput || '').trim())) input.value = '';
          storageSet(draftStorageKey(updatedSession.session_id), input?.value || '');
          await replaceSessionAndSync(updatedSession);
          if (!isCurrent(run)) return null;
          const nextSteps = Array.isArray(updatedSession.steps) ? updatedSession.steps : [];
          const nextDoneCount = (updatedSession.completed_steps || []).length;
          const lastTurn = (updatedSession.turns || []).at(-1);
          if (isCourseTrack() && state.layoutMode === 'video' && (nextDoneCount > prevDoneCount || lastTurn?.step_advanced)) {
            const nextStepIdx = Number(updatedSession.current_step_index || 0) !== prevStepIdx
              ? Number(updatedSession.current_step_index || 0)
              : (prevStepIdx + 1);
            const hasNext = nextStepIdx < nextSteps.length;
            mediaStage?.showCompletedCheckpoint?.({
              completedCount: nextDoneCount,
              totalCount: nextSteps.length,
              hasNext,
              onNext: () => {
                if (!isCurrent(run)) return;
                if (storageGet('studyone:code:rightPane') !== 'tutor') {
                  setRightPane('slides', false);
                }
                void jumpToStepIndex(nextStepIdx, true);
              },
            });
          }
          // Refresh skill graph to reflect server-calculated mastery updates
          try {
            const refreshed = await refreshCoursesMeta();
            if (!isCurrent(run)) return null;
            if (refreshed?.skill_graph) {
              renderSkillSidebar();
              skillModal?.updateGraph(refreshed.skill_graph);
            }
          } catch { /* non-fatal */ }
        }
        setStatus('s1-chat-stat', '导师已回复并持久化进度。', 's1-status-ok');
        return detail;
      } catch (err) {
        if (!isCurrent(run)) return null;
        if (err.status === 409) {
          await refreshCoursesMeta();
          if (!isCurrent(run)) return null;
          state.lastTutorError = { kind: 'chat', messageOverride, errorText: '讲解中断：会话或模型配置已更新，已同步最新版本' };
        } else {
          state.lastTutorError = { kind: 'chat', messageOverride, errorText: '讲解中断：' + (err.message || err) };
        }
        setStatus('s1-chat-stat', '', 's1-muted');
        renderTurnsAndHelp();
        return null;
      } finally {
        if (isCurrent(run) && state.activeRun === run) {
          state.inFlight = false;
          state.activeTaskId = null;
          state.activeRun = null;
          setGeneratingUi(false);
          if (streamEl) streamEl.hidden = true;
          renderCourseHeader();
          renderTurnsAndHelp();
          if (input?.value && !state.draftFailure) scheduleDraft();
        }
      }
    }

    async function cancelRun(run) {
      if (!run.taskId) { run.cancelRequested = true; return; }
      try {
        const trackSuffix = run.track !== 'studyone-code' ? `&track=${encodeURIComponent(run.track)}` : '';
        await apiJson(`/api/tasks/${encodeURIComponent(run.taskId)}/cancel?workspace=code${trackSuffix}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (isCurrent(run)) setStatus('s1-chat-stat', '已发送取消指令…');
      } catch (err) {
        if (isCurrent(run)) setStatus('s1-chat-stat', '取消失败：' + (err.message || err), 's1-status-bad');
      }
    }

    async function cancelActiveTask() {
      const run = state.activeRun;
      if (run) await cancelRun(run);
    }

    function collectCourseHotwords() {
      const words = new Set(['JSON', 'HTTP', 'POST', 'API', 'Python', 'JavaScript', 'async', 'await', 'ValueError', 'upsert', 'payload', 'entry', 'saveStore', 'saveReadingEntry', 'json.loads', 'JSON.stringify']);
      const course = state.courses[state.currentCourse];
      if (course?.title) words.add(course.title);
      const steps = state.activeSession?.steps || course?.steps || [];
      const idx = Number(state.activeSession?.current_step_index || 0);
      if (steps[idx]?.title) words.add(steps[idx].title);
      for (const ref of (course?.sources || []).slice(0, 4)) {
        const file = String(ref).split(':')[0].split('/').pop();
        if (file) words.add(file);
      }
      return Array.from(words).slice(0, 20);
    }

    async function refreshCoursesMeta(ctx = navigationContext()) {
      const catalog = await apiJson('/api/workspaces/code/courses' + trackQs({}, ctx.track));
      if (!isCurrent(ctx)) return null;
      state.courses = catalog.courses || {};
      state.learning = catalog.learning || {};
      state.skillGraph = catalog.skill_graph || state.skillGraph;
      state.configRevision = catalog.config_revision || '';
      state.catalogLoadError = '';
      syncCatalogErrorUi();
      return catalog;
    }

    function bindInteractions() {
      if (state.interactionsBound) return;
      state.interactionsBound = true;

      const supportsSavedEvent = Boolean(
        doc
        && doc === global.document
        && typeof global.CustomEvent === 'function'
        && typeof doc.addEventListener === 'function'
      );
      const headerHost = $('s1-shell-root');
      if (headerHost && global.StudyOneShell?.mountHeader) {
        global.StudyOneShell.mountHeader(headerHost, {
          current: 'code',
          onOpenSettings: () => global.StudyOneSettings?.open(
            supportsSavedEvent
              ? {}
              : {
                  onSaved: info => {
                    if (info?.config_revision) state.configRevision = info.config_revision;
                  },
                }
          ),
        });
      }
      doc.addEventListener?.('studyone:settings-saved', evt => {
        if (evt.detail?.config_revision) state.configRevision = evt.detail.config_revision;
      });

      $('s1-resume-drawer')?.addEventListener('toggle', () => { if ($('s1-resume-drawer').open) void refreshResumeQueue(); });
      $('s1-track-select')?.addEventListener('change', e => void switchTrack(e.target.value));
      $('s1-open-ingest-btn')?.addEventListener('click', () => void openIngestModal());
      $('s1-main-empty-ingest-btn')?.addEventListener('click', () => void openIngestModal());
      $('s1-catalog-retry-btn')?.addEventListener('click', () => void retryCatalogLoad({ applyDeepLink: true }));
      $('s1-sidebar-retry-btn')?.addEventListener('click', () => void retryCatalogLoad({ applyDeepLink: false }));
      $('s1-sidebar-toggle-btn')?.addEventListener('click', () => setSidebarCollapsed(!state.sidebarCollapsed));
      $('s1-right-tab-slides')?.addEventListener('click', () => setRightPane('slides', true));
      $('s1-right-tab-tutor')?.addEventListener('click', () => setRightPane('tutor', true));
      $('s1-right-tab-source')?.addEventListener('click', () => setRightPane('source', false));
      $('s1-right-tabs')?.addEventListener('keydown', e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const order = [
          ['slides', 's1-right-tab-slides'],
          ['tutor', 's1-right-tab-tutor'],
          ['source', 's1-right-tab-source'],
        ].filter(([, id]) => {
          const el = $(id);
          return el && !el.hidden;
        });
        if (!order.length) return;
        e.preventDefault();
        const currentIndex = Math.max(0, order.findIndex(([pane]) => pane === state.rightPane));
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const [nextPane, nextId] = order[(currentIndex + delta + order.length) % order.length];
        setRightPane(nextPane, nextPane !== 'source');
        $(nextId)?.focus?.();
      });
      setSidebarCollapsed(storageGet('studyone:code:sidebarCollapsed') === '1');
      const closeHeaderMenu = () => {
        const pop = $('s1-header-more-popover');
        const trig = $('s1-header-more-btn');
        if (pop) pop.hidden = true;
        trig?.setAttribute?.('aria-expanded', 'false');
      };
      $('s1-header-more-btn')?.addEventListener('click', e => {
        e.stopPropagation?.();
        const pop = $('s1-header-more-popover');
        if (!pop) return;
        const willOpen = Boolean(pop.hidden);
        pop.hidden = !willOpen;
        $('s1-header-more-btn')?.setAttribute?.('aria-expanded', String(willOpen));
      });
      $('s1-layout-toggle-btn')?.addEventListener('click', () => {
        closeHeaderMenu();
        setLayoutMode(state.layoutMode === 'video' ? 'code' : 'video');
      });
      $('s1-export-md')?.addEventListener('click', () => {
        closeHeaderMenu();
      });
      doc.addEventListener?.('click', e => {
        const wrap = $('s1-header-menu-wrap');
        const pop = $('s1-header-more-popover');
        if (!pop || pop.hidden) return;
        if (wrap?.contains && !wrap.contains(e.target)) closeHeaderMenu();
      });
      doc.addEventListener?.('keydown', e => {
        if (e.key === 'Escape') {
          const pop = $('s1-header-more-popover');
          if (pop && !pop.hidden) {
            closeHeaderMenu();
            $('s1-header-more-btn')?.focus?.();
          }
          const tf = $('s1-topic-form');
          if (tf && !tf.hidden) {
            tf.hidden = true;
            renderSessionsList();
          }
        }
      });

      const courseSelect = $('s1-course-select');
      if (courseSelect) {
        courseSelect.addEventListener('change', () => void loadCourseSessions(courseSelect.value));
      }

      $('s1-topic-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        const inp = $('s1-topic-input');
        try {
          await createTopic(inp?.value);
          if (inp) inp.value = '';
          const tf = $('s1-topic-form');
          if (tf) tf.hidden = true;
          setStatus('s1-code-status', '已新建专题会话。', 's1-status-ok');
        } catch (err) {
          setStatus('s1-code-status', err.message || String(err), 's1-status-bad');
        }
      });

      $('s1-legacy-browser-import')?.addEventListener('click', () => void importBrowserHistory());
      $('s1-confirm-outline-btn')?.addEventListener('click', () => void confirmOutline());
      $('s1-start-checkpoint-btn')?.addEventListener('click', () => void startLesson('checkpoint'));
      $('s1-start-llm-btn')?.addEventListener('click', () => void startLesson('llm'));
      $('s1-source-refresh-btn')?.addEventListener('click', e => {
        const ref = e.currentTarget?.dataset?.ref;
        if (ref) void loadSource(ref);
      });
      const scrollBehavior = () => (global.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth');
      $('s1-source-tabs-prev')?.addEventListener('click', () => {
        $('s1-source-tabs')?.scrollBy?.({ left: -180, behavior: scrollBehavior() });
      });
      $('s1-source-tabs-next')?.addEventListener('click', () => {
        $('s1-source-tabs')?.scrollBy?.({ left: 180, behavior: scrollBehavior() });
      });

      $('s1-answer')?.addEventListener('input', e => {
        if (!state.activeSession) return;
        state.draftEdit++;
        storageSet(draftStorageKey(state.activeSession.session_id), e.target.value);
        scheduleDraft();
      });

      $('s1-chat-form')?.addEventListener('submit', e => {
        e.preventDefault();
        if (state.inFlight) {
          void cancelActiveTask();
          return;
        }
        void submitAnswer();
      });
      $('s1-send-btn')?.addEventListener('click', e => {
        if (state.inFlight) {
          e.preventDefault();
          void cancelActiveTask();
        }
      });
      $('s1-cancel-btn')?.addEventListener('click', () => void cancelActiveTask());

      const voiceSlot = $('s1-voice-slot');
      const answerEl = $('s1-answer');
      if (voiceSlot && answerEl && global.StudyOneVoice?.attach) {
        global.StudyOneVoice.attach({
          slot: voiceSlot,
          target: answerEl,
          workspace: 'code',
          getHotwords: collectCourseHotwords,
          onDraftInserted: () => {
            if (!state.activeSession) return;
            state.draftEdit++;
            storageSet(draftStorageKey(state.activeSession.session_id), answerEl.value);
            scheduleDraft();
          },
        });
      }
    }

    async function retryCatalogLoad(options = {}) {
      const applyDeepLink = options.applyDeepLink === true;
      const preferredSessionId = state.activeSession?.session_id || null;
      const params = new URLSearchParams(global.location?.search || '');
      const ctx = navigationContext();
      const lectureId = applyDeepLink ? (params.get('lecture') || '') : '';
      const retryBtn = $('s1-catalog-retry-btn');
      const sidebarRetry = $('s1-sidebar-retry-btn');
      if (retryBtn) retryBtn.disabled = true;
      if (sidebarRetry) sidebarRetry.disabled = true;
      state.catalogLoadError = '';
      syncCatalogErrorUi();
      await loadTracks();
      if (!isCurrent(ctx)) {
        if (retryBtn) retryBtn.disabled = false;
        if (sidebarRetry) sidebarRetry.disabled = false;
        return null;
      }
      let catalog = null;
      try {
        catalog = await refreshCoursesMeta(ctx);
      } catch (err) {
        if (!isCurrent(ctx)) {
          if (retryBtn) retryBtn.disabled = false;
          if (sidebarRetry) sidebarRetry.disabled = false;
          return null;
        }
        state.catalogLoadError = err.message || String(err);
        renderLearningDocs();
        populateCourseSelect();
        renderCourseRoadmap();
        renderSkillSidebar();
        setLayoutMode(isCourseTrack() ? 'video' : 'code');
        syncEmptyCourseState();
        setStatus('s1-code-status', '课程目录加载失败：' + state.catalogLoadError, 's1-status-bad');
        if (retryBtn) retryBtn.disabled = false;
        if (sidebarRetry) sidebarRetry.disabled = false;
        if (lectureId && isCurrent(ctx)) await openIngestModal(lectureId, ctx);
        return null;
      }
      if (retryBtn) retryBtn.disabled = false;
      if (sidebarRetry) sidebarRetry.disabled = false;
      if (!isCurrent(ctx)) return null;
      renderLearningDocs();
      populateCourseSelect();
      renderCourseRoadmap();
      renderSkillSidebar();
      setLayoutMode(isCourseTrack() ? 'video' : 'code');

      const courseSelect = $('s1-course-select');
      const ids = Object.keys(state.courses);
      const lectureNode = lectureId ? (state.skillGraph?.nodes || []).find(n => n.lec_id === lectureId) : null;
      // An unpublished lecture has no learning node: open its import receipt directly.
      // Never initialize a different course/session as a side effect of a resume link.
      if (lectureId && !lectureNode) {
        syncEmptyCourseState();
        if (isCurrent(ctx)) await openIngestModal(lectureId, ctx);
        return catalog;
      }
      if (lectureId) {
        await openIngestModal(lectureId, ctx);
        if (!isCurrent(ctx)) return null;
      }
      const requestedCourse = applyDeepLink ? params.get('course') : state.currentCourse;
      const initialCourse = requestedCourse && state.courses[requestedCourse]
        ? requestedCourse
        : (lectureNode?.course_id || (state.courses['D1/main'] ? 'D1/main' : ids[0]));
      syncEmptyCourseState();
      if (initialCourse) {
        if (courseSelect) courseSelect.value = initialCourse;
        setStatus('s1-code-status', '', 's1-muted');
        await loadCourseSessions(initialCourse, applyDeepLink ? params.get('session') : preferredSessionId);
      } else {
        setStatus('s1-code-status', isCourseTrack()
          ? ''
          : '未在 private-courses/tutor/modules/ 发现课程模块。', isCourseTrack() ? 's1-muted' : 's1-status-bad');
      }
      return catalog;
    }

    async function init() {
      const params = new URLSearchParams(global.location?.search || '');
      const initialTrack = params.get('track') || 'studyone-code';
      state.currentTrack = initialTrack;
      bindInteractions();
      void refreshResumeQueue();
      setLayoutMode(isCourseTrack() ? 'video' : 'code');
      return retryCatalogLoad({ applyDeepLink: true });
    }

    return {
      state,
      init,
      retryCatalogLoad,
      loadTracks,
      switchTrack,
      setLayoutMode,
      setRightPane,
      setSidebarCollapsed,
      openIngestModal,
      refreshResumeQueue,
      resumeHref,
      selectExercise,
      revealAnswer,
      jumpToStepIndex,
      loadCourseSessions,
      createTopic,
      confirmOutline,
      startLesson,
      loadSource,
      focusSourceRef,
      importBrowserHistory,
      submitAnswer,
      cancelActiveTask,
      saveDraftToServer,
      openSkillModal,
      openNodeById,
    };
  }

  global.StudyOneCode = {
    createController,
    draftStorageKey,
    legacyBrowserHistory,
    renderTutorMarkdown,
    extractRefsFromMarkdown,
  };

  if (global.document && global.document.readyState !== 'loading' && global.document.getElementById('s1-code-root')) {
    void createController(global.document).init();
  } else if (global.document?.addEventListener) {
    global.document.addEventListener('DOMContentLoaded', () => {
      if (global.document.getElementById('s1-code-root')) void createController(global.document).init();
    });
  }
})(globalThis);
