/* StudyOne Course Track Creation, Asset Linking/Upload, Smart Quick Import & Inline Slot Picker, Ingest Progress & Framework Publish Modal */
(function (global) {
  'use strict';

  function esc(text) {
    return global.StudyOneShell
      ? global.StudyOneShell.escapeHtml(text)
      : String(text ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[ch]));
  }

  function slugifyTrackId(raw) {
    let slug = String(raw || '').toLowerCase().trim()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    if (!slug || !/^[a-z0-9]/.test(slug)) slug = 'course-' + Date.now().toString(36).slice(-5);
    if (slug === 'studyone-code') slug = 'course-custom';
    return slug;
  }

  function buildUploadHeaders(kind, filename) {
    return {
      'Content-Type': 'application/octet-stream',
      'X-Asset-Kind': String(kind || 'pdf'),
      'X-Filename': encodeURIComponent(String(filename || 'asset')),
    };
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    if (s < 60) return `${s}s`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}时${String(m).padStart(2, '0')}分${String(rem).padStart(2, '0')}秒`;
    return `${m}分${String(rem).padStart(2, '0')}秒`;
  }

  function parentDirOf(rawPath) {
    const clean = String(rawPath || '').trim();
    const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
    return idx > 2 ? clean.slice(0, idx) : null;
  }

  function loadRememberedDirs(tid) {
    const empty = { pdf: null, transcript: null, video: null };
    if (!tid || !global.localStorage) return empty;
    try {
      const raw = global.localStorage.getItem(`s1.course.slotDirs.${tid}`);
      if (!raw) return empty;
      const parsed = JSON.parse(raw);
      return {
        pdf: typeof parsed?.pdf === 'string' ? parsed.pdf : null,
        transcript: typeof parsed?.transcript === 'string' ? parsed.transcript : null,
        video: typeof parsed?.video === 'string' ? parsed.video : null,
      };
    } catch {
      return empty;
    }
  }

  function saveRememberedDirs(tid, dirs) {
    if (!tid || !global.localStorage) return;
    try {
      global.localStorage.setItem(`s1.course.slotDirs.${tid}`, JSON.stringify(dirs));
    } catch { /* ignore storage errors */ }
  }

  function summarizePipeline(statusObj, fallbackStartedAt) {
    const pip = statusObj?.pipeline || {};
    const wins = pip.windows || {};
    const entries = Object.entries(wins);
    const total = entries.length;
    const completed = entries.filter(([, v]) => v === 'complete').length;
    const failed = entries.filter(([, v]) => v === 'failed').length;
    const runningEntry = entries.find(([, v]) => v === 'running');
    const activeWindow = pip.active_window || (runningEntry ? runningEntry[0] : '');
    const stage = pip.stage || statusObj?.status || '';
    const isDone = statusObj?.status === 'draft_ready' || stage === 'complete';
    const isPassC = stage === 'pass_c' || stage === 'pass_c_outline' || stage === 'pass_c_exercises';
    const stageProg = pip.stage_progress && typeof pip.stage_progress === 'object' ? pip.stage_progress : null;
    const startedAt = Number(
      isPassC
        ? (pip.stage_started_at || fallbackStartedAt || 0)
        : (pip.window_started_at || pip.stage_started_at || fallbackStartedAt || 0)
    );
    const elapsedSec = startedAt > 0 ? Math.max(0, Math.round(Date.now() / 1000 - startedAt)) : 0;

    let pct = 0;
    if (isDone) {
      pct = 100;
    } else if (stage === 'transcribe') {
      // Advance smoothly 5% -> 20% during local GPU transcription so users see active progress.
      pct = Math.min(20, 5 + Math.floor(elapsedSec / 25));
    } else if (stage === 'prepare') {
      pct = 22;
    } else if (stage === 'pass_a') {
      pct = total > 0 ? Math.round(25 + (completed / total) * 55) : 25;
    } else if (stage === 'pass_b') {
      const doneB = stageProg && stageProg.total > 0 ? (stageProg.done / stageProg.total) : 0;
      pct = Math.min(88, Math.round(82 + doneB * 6));
    } else if (stage === 'pass_c_outline' || stage === 'pass_c') {
      pct = 90;
    } else if (stage === 'pass_c_exercises') {
      const doneC = stageProg && stageProg.total > 0 ? (stageProg.done / stageProg.total) : 0;
      pct = Math.min(99, 91 + Math.round(doneC * 8));
    } else if (total > 0) {
      pct = Math.round(25 + (completed / total) * 55);
    }

    const stageStep = {
      transcribe: '阶段 1/4',
      prepare: '阶段 1/4',
      pass_a: '阶段 2/4',
      pass_b: '阶段 3/4',
      pass_c: '阶段 4/4',
      pass_c_outline: '阶段 4/4',
      pass_c_exercises: '阶段 4/4',
    }[stage] || '';
    let stageLabel = pip.stage_label || '';
    if (!stageLabel) {
      if (stage === 'transcribe') stageLabel = '正在使用本机 GPU 转录视频';
      else if (stage === 'prepare') stageLabel = '正在解析课件与逐字稿';
      else if (stage === 'pass_a') stageLabel = total > 0 ? `正在分窗提取知识点（${completed}/${total}）` : `已完成 ${pct}%`;
      else if (stage === 'pass_b') {
        const sub = stageProg && stageProg.total > 0 ? `（${stageProg.done}/${stageProg.total}）` : '';
        stageLabel = `正在进行关键帧视觉核对${sub}`;
      } else if (stage === 'pass_c_outline' || stage === 'pass_c') stageLabel = '正在编排知识框架大纲';
      else if (stage === 'pass_c_exercises') {
        const sub = stageProg && stageProg.total > 0 ? `（${stageProg.done}/${stageProg.total}）` : '';
        stageLabel = `正在生成练习题${sub}`;
      } else if (isDone) stageLabel = '已完成';
      else stageLabel = stage || '处理中';
    }

    return {
      entries,
      total,
      completed,
      failed,
      activeWindow,
      stage,
      stageStep,
      stageLabel,
      stageProg,
      isPassC,
      isDone,
      elapsedSec,
      pct,
    };
  }

  async function apiJson(url, options) {
    const res = await global.fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `请求失败 (${res.status})`);
      err.status = res.status;
      err.code = data.code || '';
      err.data = data;
      throw err;
    }
    return data;
  }

  function createModalController(doc = global.document, callbacks = {}) {
    let modalEl = null;
    let activeTab = 'ingest'; // 'ingest' | 'manage'
    let tracks = [];
    let trackId = '';
    let assets = [];
    let lectures = [];
    let selectedAssets = { pdf: '', transcript: '', video: '' };
    let formDraft = {
      title: '',
      mode: 'transcript_slides',
      pageStart: '',
      pageEnd: '',
      enablePassB: true,
      moreOpen: false,
    };
    let pathOpenByKind = { pdf: false, transcript: false, video: false };
    let slotErrors = { pdf: '', transcript: '', video: '' };
    let publishedResult = null;
    let pollTimer = null;
    let tickTimer = null;
    let pollErrorCount = 0;
    let currentLecId = '';
    let currentStatus = null;
    let trackedStatuses = new Map(); // lec_id -> latest status object (multi-task queue view)
    let draftLecId = '';
    let draftFramework = null;
    let draftKey = '';
    let renderedDraftKey = '';
    let selectedDraftNodeIds = new Set();
    let publishStageId = 'stage-1';
    let statusMsg = '';
    let statusCls = 's1-muted';
    let showAuthButton = false;
    let phaseTimers = new Map(); // lec_id -> { key, start }
    let newTrackOpen = false;
    let viewEpoch = 0;
    let trackLoadSeq = 0;
    let quickBatchSeq = 0;
    let submitting = false;
    let channelInfo = null;
    let channelError = '';

    const sourceContext = () => ({ trackId, epoch: viewEpoch });
    const isCurrentSource = source => source.trackId === trackId && source.epoch === viewEpoch
      && (source.quickBatch === undefined || source.quickBatch === quickBatchSeq);

    function resetReceiptView() {
      viewEpoch += 1;
      submitting = false;
      stopTimers();
      currentLecId = '';
      currentStatus = null;
      trackedStatuses.clear();
      phaseTimers.clear();
      setDraftFramework('', null);
      renderedDraftKey = '';
      publishedResult = null;
      pollErrorCount = 0;
      statusMsg = '';
      statusCls = 's1-muted';
      showAuthButton = false;
    }

    async function refreshChannels() {
      const source = sourceContext();
      try {
        const info = await apiJson('/api/health');
        if (!isCurrentSource(source)) return;
        channelInfo = { text: info.text, vision: info.vision };
        channelError = '';
      } catch {
        if (!isCurrentSource(source)) return;
        channelInfo = null;
        channelError = '无法读取模型通道状态，请刷新状态或打开模型设置后重试。';
      }
      renderChannelDisclosure();
    }

    let tmState = {
      shareUrl: '',
      directMediaUrl: '',
      directTitle: '',
      saveDir: 'D:\\CityU',
      authorizedRoots: [],
      browserAvailable: true,
      sessionActive: false,
      pageTitle: '',
      filter: '',
      renameTemplate: 'Lecture {n} - {title}',
      transcriptMode: 'auto_gpu',
      items: [], // [{ id, title, duration, date, share_url, video_url, video_view, has_transcript, selected, customName }]
      scanning: false,
      opening: false,
      closing: false,
      statusLoaded: false,
    };

    function sanitizeTmFilename(name) {
      const cleaned = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
      return cleaned || 'Lecture';
    }

    function applyTmRenameTemplate() {
      let seq = 1;
      for (const item of tmState.items) {
        if (!item.selected) continue;
        const n = String(seq).padStart(2, '0');
        const rendered = String(tmState.renameTemplate || 'Lecture {n} - {title}')
          .replace(/\{n\}/g, n)
          .replace(/\{title\}/g, item.title || `录制${n}`);
        item.customName = sanitizeTmFilename(rendered);
        seq += 1;
      }
    }

    async function loadTmStatus() {
      try {
        const res = await apiJson('/api/workspaces/code/tencent-meeting/status');
        tmState.browserAvailable = res.browser_available !== false;
        tmState.sessionActive = Boolean(res.session_active);
        if (res.default_save_dir && (!tmState.statusLoaded || !tmState.saveDir)) {
          tmState.saveDir = String(res.default_save_dir);
        }
        tmState.authorizedRoots = Array.isArray(res.authorized_roots) ? res.authorized_roots : [];
        tmState.statusLoaded = true;
      } catch { /* fallback to default D:\CityU */ }
    }

    function renderTencentMeetingPanel() {
      const kw = String(tmState.filter || '').trim().toLowerCase();
      const visibleItems = tmState.items.filter(it => !kw || String(it.title || '').toLowerCase().includes(kw) || String(it.customName || '').toLowerCase().includes(kw));
      const selectedCount = tmState.items.filter(it => it.selected).length;
      const listHtml = tmState.items.length
        ? visibleItems.map(it => {
          const viewLabel = it.video_view === 'screen' ? '共享屏幕' : it.video_view === 'speaker' ? '仅说话人' : '';
          const meta = [it.duration, it.date, viewLabel, it.has_transcript ? '含云转写' : ''].filter(Boolean).join(' · ');
          return `
            <div class="s1-tm-row" data-tm-row="${esc(it.id)}" style="display:flex;flex-direction:column;gap:4px;padding:6px 0;border-bottom:1px solid var(--s1-line,#e5e7eb)">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                <input type="checkbox" data-tm-check="${esc(it.id)}"${it.selected ? ' checked' : ''}>
                <strong style="font-size:13px">${esc(it.title || it.id)}</strong>
                ${meta ? `<span class="s1-muted" style="font-size:12px">${esc(meta)}</span>` : ''}
              </label>
              <input type="text" data-tm-rename="${esc(it.id)}" value="${esc(it.customName || it.title || '')}" placeholder="重命名后的讲次名称（自动保存为同名 .mp4）" style="font-size:12.5px">
            </div>`;
        }).join('') || '<p class="s1-muted">没有匹配该关键词的录制条目</p>'
        : '<p class="s1-muted">点击「打开登录窗口」扫码登录后，再点击「扫描录制列表」挑选要抓取的录制。</p>';

      return `
        <div class="s1-ingest-assets s1-tm-import-panel">
          <div class="s1-asset-slot">
            <label class="s1-field-col">
              <span>腾讯会议分享链接 *</span>
              <input type="url" id="s1-tm-url" placeholder="https://meeting.tencent.com/cw/..." value="${esc(tmState.shareUrl)}">
            </label>
            <label class="s1-field-col" style="margin-top:8px">
              <span>视频存放目录（默认 D:\\CityU，可自行调整）</span>
              <input type="text" id="s1-tm-save-dir" value="${esc(tmState.saveDir)}" placeholder="D:\\CityU">
            </label>
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;align-items:center">
              <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" id="s1-tm-open-btn"${tmState.opening || !tmState.browserAvailable ? ' disabled' : ''}>${tmState.opening ? '正在打开…' : '1. 打开登录窗口'}</button>
              <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" id="s1-tm-scan-btn"${tmState.scanning ? ' disabled' : ''}>${tmState.scanning ? '扫描中…' : '2. 扫描录制列表'}</button>
              <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" id="s1-tm-close-btn"${tmState.sessionActive ? '' : ' hidden'}${tmState.closing ? ' disabled' : ''}>${tmState.closing ? '正在关闭…' : '关闭登录窗口'}</button>
              <span class="s1-muted" style="font-size:12px">${!tmState.browserAvailable ? '本机未检测到 Edge/Chrome，无法打开登录窗口' : (tmState.sessionActive ? '登录窗口已开启（仅本人扫码，不保存密码）' : '零密码存储，由你本人扫码登录')}</span>
            </div>
          </div>

          <div class="s1-asset-slot">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px">
              <input type="search" id="s1-tm-filter" value="${esc(tmState.filter)}" placeholder="按录制名称筛选" style="flex:1;min-width:140px">
              <input type="text" id="s1-tm-rename-tpl" value="${esc(tmState.renameTemplate)}" placeholder="命名模板，如 Lecture {n} - {title}" style="flex:1;min-width:160px">
              <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" id="s1-tm-apply-tpl">应用命名</button>
            </div>
            <div class="s1-muted" style="font-size:12px;margin-bottom:4px">${tmState.pageTitle ? `${esc(tmState.pageTitle)} · ` : ''}已扫描 ${tmState.items.length} 条 · 已勾选 ${selectedCount} 条</div>
            <div id="s1-tm-list" style="max-height:220px;overflow:auto">${listHtml}</div>
          </div>

          <div class="s1-asset-slot">
            <details class="s1-tm-direct-details"${tmState.directMediaUrl ? ' open' : ''}>
              <summary style="cursor:pointer;font-size:13px">或直接粘贴播放器 MP4 地址（可选，如 <code>*_screen.mp4?token=...</code>）</summary>
              <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">
                <label class="s1-field-col">
                  <span>播放器 MP4 完整地址（仅本地一次性下载，不保存 token）</span>
                  <input type="url" id="s1-tm-direct-url" value="${esc(tmState.directMediaUrl)}" placeholder="https://..._screen.mp4?token=...">
                </label>
                <label class="s1-field-col">
                  <span>讲次名称（可选，留空自动使用视频文件名）</span>
                  <input type="text" id="s1-tm-direct-title" value="${esc(tmState.directTitle)}" placeholder="如 Lecture 01 - 课程主题">
                </label>
              </div>
            </details>
          </div>

          <div class="s1-asset-slot">
            <label class="s1-field-col">
              <span>转写与处理流水线</span>
              <select id="s1-tm-transcript-mode">
                <option value="auto_gpu"${tmState.transcriptMode === 'auto_gpu' ? ' selected' : ''}>下载视频并接入本机 GPU 自动转写流水线</option>
                <option value="prefer_cloud_transcript"${tmState.transcriptMode === 'prefer_cloud_transcript' ? ' selected' : ''}>优先复用腾讯会议云转写（无则回退 GPU 转写）</option>
              </select>
            </label>
          </div>
          ${renderAssetSlot('pdf', '配套课件 PDF（可选）', false)}
        </div>
      `;
    }

    function usesLocalVision() {
      if (formDraft.mode === 'tencent_meeting') return Boolean(formDraft.enablePassB);
      return formDraft.mode !== 'youtube' && formDraft.mode !== 'slides_only'
        && Boolean(selectedAssets.video) && formDraft.enablePassB;
    }

    function renderChannelDisclosure() {
      const slot = modalEl?.querySelector?.('#s1-channel-disclosure');
      if (!slot) return;
      const describe = kind => {
        const ch = channelInfo?.[kind];
        return ch ? `${ch.provider || ch.channel || '未设置'} · ${ch.model || '未设置模型'}（${ch.ready === true ? '已配置' : '需配置'}）` : '尚未确认';
      };
      slot.innerHTML = `
        <p>文本内容将发送至：${esc(describe('text'))}。</p>
        <p>视觉通道：${esc(describe('vision'))}。${usesLocalVision()
          ? '已开启画面核对：本地录像的关键帧会发送至该视觉通道。'
          : '当前不发送本地录像关键帧。'}</p>
        <p class="s1-muted">通道状态表示配置就绪，未进行连接测试。${esc(channelError)}</p>
        ${formDraft.enablePassB ? '<button type="button" class="s1-btn s1-btn-sm" id="s1-disable-pass-b">关闭画面核对</button>' : '<span>画面核对已关闭</span>'}
        <button type="button" class="s1-btn s1-btn-sm" id="s1-channel-settings">打开模型设置</button>
        <button type="button" class="s1-btn s1-btn-sm" id="s1-channel-refresh">刷新通道状态</button>`;
      slot.querySelector?.('#s1-disable-pass-b')?.addEventListener('click', () => {
        formDraft.enablePassB = false;
        const check = modalEl.querySelector?.('#s1-enable-pass-b');
        if (check) check.checked = false;
        renderChannelDisclosure();
      });
      slot.querySelector?.('#s1-channel-settings')?.addEventListener('click', () => global.StudyOneSettings?.open?.({ tab: usesLocalVision() ? 'vision' : 'text' }));
      slot.querySelector?.('#s1-channel-refresh')?.addEventListener('click', () => void refreshChannels());
    }

    // Independent Box A: Smart quick import list (auto-matched or pairing table, zero folder nav)
    let quickBox = {
      open: true,
      loaded: false,
      data: null,
      loading: false,
      error: '',
    };
    let quickReqSeq = 0;

    // Independent Box B: Fixed-height compact inline folder/file picker inside a single asset slot
    let slotPicker = {
      kind: null, // null | 'pdf' | 'transcript' | 'video'
      path: null,
      data: null,
      loading: false,
      error: '',
    };
    let lastSlotDirByKind = { pdf: null, transcript: null, video: null };
    let slotReqSeq = 0;
    let escBound = false;

    function rememberSlotDir(kind, dirPath, forTrackId = trackId) {
      if (!dirPath || !forTrackId) return;
      if (forTrackId === trackId) {
        lastSlotDirByKind[kind] = dirPath;
        saveRememberedDirs(forTrackId, lastSlotDirByKind);
      } else {
        const dirs = loadRememberedDirs(forTrackId);
        dirs[kind] = dirPath;
        saveRememberedDirs(forTrackId, dirs);
      }
    }

    function setDraftFramework(lid, fw) {
      if (!fw) {
        draftLecId = '';
        draftFramework = null;
        draftKey = '';
        publishStageId = 'stage-1';
        selectedDraftNodeIds = new Set();
        return;
      }
      const nextKey = `${lid}:${fw.draft_version || ''}`;
      const rec = fw.stage_recommendation || {};
      draftLecId = lid;
      draftFramework = fw;
      publishStageId = String(rec.stage_id || fw.recommended_stage_id || 'stage-1').trim() || 'stage-1';
      if (nextKey !== draftKey) {
        draftKey = nextKey;
        const nodes = Array.isArray(fw.nodes) ? fw.nodes : [];
        selectedDraftNodeIds = new Set(nodes.map(n => n.node_id));
      }
    }

    function stopTimers() {
      if (pollTimer && typeof global.clearTimeout === 'function') {
        global.clearTimeout(pollTimer);
      }
      pollTimer = null;
      if (tickTimer && typeof global.clearInterval === 'function') {
        global.clearInterval(tickTimer);
      }
      tickTimer = null;
    }

    function notifyQueueState() {
      callbacks.onQueueState?.({visible: Boolean(modalEl && !modalEl.hidden), active: hasAnyActiveJob()});
    }

    function hasAnyActiveJob() {
      for (const st of trackedStatuses.values()) {
        if (['queued', 'running', 'cancelling'].includes(st?.status)) return true;
      }
      return Boolean(currentStatus && ['queued', 'running', 'cancelling'].includes(currentStatus.status));
    }

    function ensureTickTimer() {
      if (tickTimer || typeof global.setInterval !== 'function') return;
      if (!hasAnyActiveJob()) return;
      tickTimer = global.setInterval(() => {
        if (!hasAnyActiveJob()) {
          if (typeof global.clearInterval === 'function') global.clearInterval(tickTimer);
          tickTimer = null;
          return;
        }
        modalEl?.querySelectorAll?.('[data-stage-elapsed]')?.forEach(el => {
          const lid = el.dataset.stageElapsed;
          const st = trackedStatuses.get(lid) || (lid === currentLecId ? currentStatus : null);
          if (!st || !['queued', 'running', 'cancelling'].includes(st.status)) return;
          const info = summarizePipeline(st, phaseTimers.get(lid)?.start || 0);
          el.textContent = formatDuration(info.elapsedSec);
        });
      }, 1000);
    }

    function syncStageTimer(st) {
      if (!st?.lec_id) return;
      const lid = st.lec_id;
      const pip = st.pipeline || {};
      const wins = pip.windows || {};
      const runningEntry = Object.entries(wins).find(([, v]) => v === 'running');
      const winKey = pip.active_window || (runningEntry ? runningEntry[0] : '');
      const stage = pip.stage || st.status || '';
      const isPassC = stage === 'pass_c' || stage === 'pass_c_outline' || stage === 'pass_c_exercises';
      const subDone = pip.stage_progress?.done ?? '';
      const phaseKey = isPassC ? `${stage}:${subDone}` : `${stage}:${winKey}`;
      const backendStart = Number(
        isPassC ? (pip.stage_started_at || 0) : (pip.window_started_at || pip.stage_started_at || 0)
      );
      if (['queued', 'running', 'cancelling'].includes(st.status)) {
        const prev = phaseTimers.get(lid);
        if (backendStart > 0) {
          phaseTimers.set(lid, { key: phaseKey, start: backendStart });
        } else if (!prev || prev.key !== phaseKey) {
          phaseTimers.set(lid, { key: phaseKey, start: Date.now() / 1000 });
        }
      } else {
        phaseTimers.delete(lid);
      }
    }

    function captureFormFromDom() {
      const body = modalEl?.querySelector?.('#s1-ingest-body');
      if (!body || activeTab !== 'ingest') return;
      const titleEl = body.querySelector?.('#s1-ingest-title');
      const modeEl = body.querySelector?.('#s1-ingest-mode');
      const startEl = body.querySelector?.('#s1-page-start');
      const endEl = body.querySelector?.('#s1-page-end');
      const passBEl = body.querySelector?.('#s1-enable-pass-b');
      const moreEl = body.querySelector?.('#s1-ingest-more-options');
      if (titleEl) formDraft.title = titleEl.value;
      if (modeEl) formDraft.mode = modeEl.value;
      if (startEl) formDraft.pageStart = startEl.value;
      if (endEl) formDraft.pageEnd = endEl.value;
      if (passBEl) formDraft.enablePassB = Boolean(passBEl.checked);
      if (moreEl && 'open' in moreEl) formDraft.moreOpen = Boolean(moreEl.open);
    }

    function computeCurrentIngestStep() {
      if (draftFramework || publishedResult) return 4;
      if (hasAnyActiveJob()) return 3;
      const hasRequired = Boolean(selectedAssets.pdf)
        && (formDraft.mode === 'slides_only' || Boolean(selectedAssets.transcript));
      return hasRequired ? 2 : 1;
    }

    function renderStepsHeader() {
      const stepsEl = modalEl?.querySelector?.('#s1-ingest-steps');
      if (!stepsEl) return;
      stepsEl.hidden = activeTab !== 'ingest';
      if (activeTab !== 'ingest') return;
      const cur = computeCurrentIngestStep();
      const labels = [
        [1, '选材料'],
        [2, '确认'],
        [3, '构建'],
        [4, '发布'],
      ];
      stepsEl.innerHTML = labels.map(([n, text]) =>
        `<span class="s1-ingest-step${n === cur ? ' is-current' : ''}"><span>${n}</span><span>${esc(text)}</span></span>`
      ).join('');
    }

    function setSlotError(kind, msg) {
      if (!kind) return;
      slotErrors[kind] = msg || '';
      const errEl = modalEl?.querySelector?.(`[data-slot-error="${kind}"]`);
      if (errEl) {
        errEl.textContent = slotErrors[kind];
        errEl.hidden = !slotErrors[kind];
      }
    }

    function clearAllSlotErrors() {
      slotErrors = { pdf: '', transcript: '', video: '' };
      for (const k of ['pdf', 'transcript', 'video']) {
        const errEl = modalEl?.querySelector?.(`[data-slot-error="${k}"]`);
        if (errEl) {
          errEl.textContent = '';
          errEl.hidden = true;
        }
      }
    }

    // Blank import drafts belong to the previous course space. Switching space (or
    // swapping the lecture video link) must not leak title, page range or captions.
    function resetFormDraft(options = {}) {
      formDraft = {
        title: '',
        mode: 'transcript_slides',
        pageStart: '',
        pageEnd: '',
        enablePassB: true,
        moreOpen: false,
      };
      if (options.keepMode && options.mode) formDraft.mode = options.mode;
    }

    // Shared page-range guard: half-filled, non-integer or reversed ranges must be
    // reported before submit instead of silently dropping page_range.
    function validatePageRange(rawStart, rawEnd) {
      const start = String(rawStart ?? '').trim();
      const end = String(rawEnd ?? '').trim();
      if (!start && !end) return { ok: true, range: undefined };
      if (!start || !end) return { ok: false, error: '课件页码范围需同时填写起始页与结束页' };
      const first = Number(start);
      const last = Number(end);
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < 1) {
        return { ok: false, error: '课件页码需为不小于 1 的整数' };
      }
      if (first > last) return { ok: false, error: '起始页不能大于结束页' };
      return { ok: true, range: [first, last] };
    }

    function ensureModal() {
      if (modalEl) return modalEl;
      if (!doc || typeof doc.createElement !== 'function') return null;
      modalEl = doc.createElement('div');
      modalEl.id = 's1-ingest-modal';
      modalEl.className = 's1-skill-modal';
      modalEl.hidden = true;
      modalEl.innerHTML = `
        <div class="s1-skill-backdrop" data-close-ingest></div>
        <div class="s1-skill-dialog s1-ingest-dialog" role="dialog" aria-modal="true" aria-label="导入课程">
          <header class="s1-skill-dialog-head">
            <div class="s1-skill-tabs" role="tablist">
              <button type="button" class="s1-tab-btn" data-ingest-tab="ingest">导入课程讲次</button>
              <button type="button" class="s1-tab-btn" data-ingest-tab="manage">已导入讲次与资产</button>
            </div>
            <button type="button" class="s1-btn" data-close-ingest>关闭</button>
          </header>
          <div class="s1-ingest-steps" id="s1-ingest-steps" aria-label="导入步骤"></div>
          <div class="s1-skill-dialog-body s1-ingest-body" id="s1-ingest-body"></div>
          <div class="s1-submodal-overlay" id="s1-new-track-modal" hidden>
            <div class="s1-submodal-box" role="dialog" aria-modal="true" aria-label="新建课程空间">
              <div class="s1-submodal-head">
                <strong>新建课程空间</strong>
                <button type="button" class="s1-btn s1-btn-sm" data-close-new-track>关闭</button>
              </div>
              <div class="s1-submodal-body">
                <label class="s1-field-col">
                  <span>空间名称</span>
                  <input type="text" id="s1-new-track-title" autocomplete="off">
                </label>
                <label class="s1-field-col">
                  <span>空间标识（可选）</span>
                  <input type="text" id="s1-new-track-id" autocomplete="off">
                </label>
                <div class="s1-status-bad" id="s1-new-track-err" style="font-size:12px"></div>
              </div>
              <div class="s1-submodal-foot">
                <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-close-new-track>取消</button>
                <button type="button" class="s1-btn s1-btn-sm s1-btn-primary" id="s1-create-track-btn">创建</button>
              </div>
            </div>
          </div>
        </div>
      `;
      doc.body.appendChild(modalEl);
      modalEl.querySelectorAll?.('[data-close-ingest]').forEach(el => {
        el.addEventListener('click', close);
      });
      modalEl.querySelectorAll?.('[data-close-new-track]').forEach(el => {
        el.addEventListener('click', closeNewTrackModal);
      });
      modalEl.querySelector?.('#s1-create-track-btn')?.addEventListener('click', async () => {
        const titleInp = modalEl.querySelector?.('#s1-new-track-title');
        const idInp = modalEl.querySelector?.('#s1-new-track-id');
        const errEl = modalEl.querySelector?.('#s1-new-track-err');
        const title = String(titleInp?.value || '').trim();
        const rawId = String(idInp?.value || '').trim();
        if (!title) {
          if (errEl) errEl.textContent = '请输入空间名称';
          return;
        }
        try {
          if (errEl) errEl.textContent = '';
          await createTrack(rawId, title, '');
          closeNewTrackModal();
        } catch (err) {
          if (errEl) errEl.textContent = err.message || String(err);
        }
      });
      modalEl.querySelectorAll?.('[data-ingest-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
          captureFormFromDom();
          activeTab = btn.dataset.ingestTab;
          render();
        });
      });
      if (!escBound && typeof doc.addEventListener === 'function') {
        escBound = true;
        doc.addEventListener('keydown', e => {
          if (e.key !== 'Escape' || !modalEl || modalEl.hidden) return;
          if (doc.querySelector?.('.s1-set-overlay.open')) return;
          if (newTrackOpen) {
            closeNewTrackModal();
            return;
          }
          close();
        });
      }
      return modalEl;
    }

    function openNewTrackModal() {
      const root = ensureModal();
      if (!root) return;
      newTrackOpen = true;
      const box = root.querySelector?.('#s1-new-track-modal');
      if (box) box.hidden = false;
      const titleInp = root.querySelector?.('#s1-new-track-title');
      const idInp = root.querySelector?.('#s1-new-track-id');
      const errEl = root.querySelector?.('#s1-new-track-err');
      if (titleInp) {
        titleInp.value = '';
        titleInp.focus?.();
      }
      if (idInp) idInp.value = '';
      if (errEl) errEl.textContent = '';
    }

    function closeNewTrackModal() {
      newTrackOpen = false;
      const box = modalEl?.querySelector?.('#s1-new-track-modal');
      if (box) box.hidden = true;
    }

    function setNote(text, cls = 's1-muted', needAuth = false) {
      statusMsg = text || '';
      statusCls = cls;
      showAuthButton = Boolean(needAuth);
      const el = modalEl?.querySelector?.('#s1-ingest-note');
      if (el) {
        el.className = statusCls;
        el.textContent = statusMsg;
      }
      const authBtn = modalEl?.querySelector?.('#s1-ingest-open-auth');
      if (authBtn) authBtn.hidden = !showAuthButton;
    }

    async function loadTrackData(tid) {
      if (tid !== trackId) {
        resetReceiptView();
        selectedAssets = { pdf: '', transcript: '', video: '' };
        assets = [];
        lectures = [];
      }
      trackId = tid;
      const source = sourceContext();
      const seq = ++trackLoadSeq;
      lastSlotDirByKind = loadRememberedDirs(tid);
      if (!trackId || trackId === 'studyone-code') {
        assets = [];
        lectures = [];
        return;
      }
      const [aRes, lRes] = await Promise.all([
        apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(tid)}/assets`),
        apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(tid)}/lectures`),
      ]);
      if (!isCurrentSource(source) || seq !== trackLoadSeq) return false;
      assets = Array.isArray(aRes.assets) ? aRes.assets : [];
      lectures = Array.isArray(lRes.lectures) ? lRes.lectures : [];
      return true;
    }

    async function restoreRelevantLecture(lectureId = '') {
      if (!trackId) return;
      const source = sourceContext();
      const requested = lectureId ? lectures.find(l => l.lec_id === lectureId) : null;
      if (lectureId && !requested) {
        setNote('该课程空间中找不到指定讲次，请在已导入讲次中重新选择。', 's1-status-bad');
        return;
      }
      const unpublished = lectures.filter(l => !l.published_version);
      const activeAndDraft = unpublished.filter(l =>
        ['running', 'queued', 'cancelling', 'draft_ready'].includes(l.status)
      );
      const toTrack = [...activeAndDraft];
      if (requested && !toTrack.some(l => l.lec_id === lectureId)) toTrack.push(requested);
      if (!toTrack.length) {
        const fallbackOrder = ['failed', 'interrupted', 'cancelled'];
        for (const st of fallbackOrder) {
          const hit = unpublished.find(l => l.status === st);
          if (hit) {
            toTrack.push(hit);
            break;
          }
        }
      }
      if (!toTrack.length) return;
      for (const l of toTrack) {
        if (!trackedStatuses.has(l.lec_id)) trackedStatuses.set(l.lec_id, l);
      }
      if (requested) currentLecId = requested.lec_id;
      if (!currentLecId || !trackedStatuses.has(currentLecId)) {
        const primary = toTrack.find(l => l.status === 'running')
          || toTrack.find(l => l.status === 'draft_ready')
          || toTrack[0];
        currentLecId = primary.lec_id;
      }
      try {
        await pollOnce();
        if (isCurrentSource(source) && hasAnyActiveJob()) schedulePoll(1000);
      } catch { /* ignore restore failures */ }
    }

    function findUniqueResumableByTitle(rawTitle) {
      const normTitle = String(rawTitle || '').trim().toLowerCase();
      if (!normTitle || !lectures.length) return { match: null, ambiguous: false };
      const hits = lectures.filter(l =>
        !l.published_version
        && ['cancelled', 'failed', 'interrupted', 'draft_ready', 'running', 'queued', 'cancelling'].includes(l.status)
        && String(l.title || '').trim().toLowerCase() === normTitle
      );
      if (hits.length === 1) return { match: hits[0], ambiguous: false };
      return { match: null, ambiguous: hits.length > 1 };
    }

    async function fetchAuthorizedDir(rawPath, kind, autoEnterSingleRoot) {
      const params = new URLSearchParams();
      if (rawPath) params.set('path', rawPath);
      if (kind && kind !== 'all') params.set('kind', kind);
      const qs = params.toString();
      let data = await apiJson(`/api/workspaces/code/authorized-browse${qs ? '?' + qs : ''}`);
      if (autoEnterSingleRoot && !rawPath && Array.isArray(data.roots) && data.roots.length === 1) {
        const subParams = new URLSearchParams({ path: data.roots[0].path });
        if (kind && kind !== 'all') subParams.set('kind', kind);
        data = await apiJson(`/api/workspaces/code/authorized-browse?${subParams.toString()}`);
      }
      return data;
    }

    async function browseQuickImport(rawPath = null) {
      const reqId = ++quickReqSeq;
      quickBox.open = true;
      quickBox.loading = !quickBox.data;
      quickBox.error = '';
      renderQuickImportSlot();
      try {
        const data = await fetchAuthorizedDir(rawPath, 'all', false);
        if (reqId !== quickReqSeq) return null;
        quickBox.data = data;
        quickBox.loaded = true;
        quickBox.loading = false;
        quickBox.error = '';
        renderQuickImportSlot();
        return data;
      } catch (err) {
        if (reqId !== quickReqSeq) return null;
        quickBox.loading = false;
        quickBox.error = (err.status === 404 && String(err.message || '').includes('unknown api'))
          ? '请先重启本地 server.py 后刷新页面'
          : (err.message || String(err));
        renderQuickImportSlot();
        return null;
      }
    }

    async function browseSlotFolder(kind, rawPath = null, opts = {}) {
      const reqId = ++slotReqSeq;
      const prevKind = slotPicker.kind;
      const sameKindHasData = prevKind === kind && Boolean(slotPicker.data);
      slotPicker.kind = kind;
      slotPicker.loading = true;
      slotPicker.error = '';
      if (rawPath !== null && rawPath !== undefined) slotPicker.path = rawPath;
      if (prevKind && prevKind !== kind) {
        slotPicker.data = null;
        renderSlotPicker(prevKind);
      }
      if (sameKindHasData) {
        const activeBox = modalEl?.querySelector?.(`[data-active-picker="${kind}"]`);
        activeBox?.classList?.add?.('is-loading');
      } else {
        renderSlotPicker(kind);
      }
      try {
        const data = await fetchAuthorizedDir(rawPath, kind, Boolean(opts.autoEnterSingleRoot));
        if (reqId !== slotReqSeq || slotPicker.kind !== kind) return null;
        slotPicker.data = data;
        slotPicker.path = data.current || null;
        if (data.current) rememberSlotDir(kind, data.current);
        slotPicker.loading = false;
        slotPicker.error = '';
        renderSlotPicker(kind);
        return data;
      } catch (err) {
        if (reqId !== slotReqSeq || slotPicker.kind !== kind) return null;
        slotPicker.loading = false;
        slotPicker.error = (err.status === 404 && String(err.message || '').includes('unknown api'))
          ? '请先重启本地 server.py 后刷新页面'
          : (err.message || String(err));
        renderSlotPicker(kind);
        return null;
      }
    }

    async function browseAuthorized(rawPath = null, targetKind = 'all', opts = {}) {
      if (targetKind === 'pdf' || targetKind === 'transcript' || targetKind === 'video') {
        return browseSlotFolder(targetKind, rawPath, opts);
      }
      return browseQuickImport(rawPath);
    }

    async function linkLocalAsset(kind, rawPath, opts = {}) {
      const clean = String(rawPath || '').trim();
      const source = opts.source || sourceContext();
      if (!isCurrentSource(source)) return null;
      if (!source.trackId) {
        const msg = '请先新建或选择课程空间后再选择文件';
        setSlotError(kind, msg);
        return setNote(msg, 's1-status-bad');
      }
      if (!clean) {
        const msg = '请输入本机文件路径，或点击「选择文件」从授权目录选取';
        setSlotError(kind, msg);
        return setNote(msg, 's1-status-bad');
      }
      if (!opts.skipCapture) captureFormFromDom();
      if (!opts.silent) setNote('正在读取文件…');
      try {
        const asset = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/assets/link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: clean, kind }),
        });
        if (!isCurrentSource(source)) return null;
        if (opts.applySelection !== false) {
          selectedAssets[kind] = asset.asset_id;
          setSlotError(kind, '');
          if (!formDraft.title && kind === 'pdf' && asset.display_name) {
            formDraft.title = String(asset.display_name).replace(/\.[^.]+$/, '');
          }
        }
        rememberSlotDir(kind, parentDirOf(clean), source.trackId);
        if (!opts.skipReload) {
          if (await loadTrackData(source.trackId) === false || !isCurrentSource(source)) return null;
        }
        if (!opts.silent) {
          if (slotPicker.kind === kind) slotPicker.kind = null;
          setNote(`已选定 ${asset.display_name}`, 's1-status-ok');
          render();
        }
        return asset;
      } catch (err) {
        if (!isCurrentSource(source)) return null;
        const needAuth = err.code === 'asset_root_required' || err.code === 'asset_root_revoked';
        const actionable = needAuth
          ? '这个文件夹没有授权。添加授权目录后再选择'
          : `无法读取该文件（${err.message || err}）。请核对路径或改用「从电脑上传」`;
        setSlotError(kind, actionable);
        setNote(actionable, 's1-status-bad', needAuth);
        return null;
      }
    }

    async function batchLinkQuickLecture(item) {
      if (!item) return null;
      if (!trackId || trackId === 'studyone-code') {
        setNote('请先新建或选择课程空间', 's1-status-bad');
        return null;
      }
      captureFormFromDom();
      const source = { ...sourceContext(), quickBatch: ++quickBatchSeq };
      clearAllSlotErrors();
      setNote(`正在填入 ${item.title}…`);
      const batchOpts = { skipReload: true, silent: true, skipCapture: true, applySelection: false, source };

      const pdfAsset = item.pdf_path
        ? await linkLocalAsset('pdf', item.pdf_path, batchOpts)
        : null;
      if (!isCurrentSource(source) || !pdfAsset) return null;

      const trAsset = item.transcript_path
        ? await linkLocalAsset('transcript', item.transcript_path, batchOpts)
        : null;
      if (!isCurrentSource(source) || (item.transcript_path && !trAsset)) return null;

      let vidAsset = null;
      let videoError = '';
      if (item.video_path) {
        vidAsset = await linkLocalAsset('video', item.video_path, batchOpts);
        if (!isCurrentSource(source)) return null;
        if (!vidAsset) videoError = slotErrors.video || '录像关联失败，请重新选择录像，或确认仅使用课件与逐字稿继续。';
      }

      if (await loadTrackData(source.trackId) === false || !isCurrentSource(source)) return null;

      // Atomically replace all asset slots so unmatched slots (e.g. a second lecture without video) never retain stale assets
      selectedAssets = {
        pdf: pdfAsset.asset_id || '',
        transcript: trAsset ? (trAsset.asset_id || '') : '',
        video: vidAsset ? (vidAsset.asset_id || '') : '',
      };
      clearAllSlotErrors();
      if (videoError) setSlotError('video', videoError);
      if (item.title) formDraft.title = item.title;
      formDraft.mode = trAsset ? 'transcript_slides' : 'slides_only';
      slotPicker.kind = null;
      setNote(videoError ? `课件已填入，但录像关联失败。请重新选择录像，或确认仅使用课件与逐字稿继续。` : `已填入「${item.title}」`, videoError ? 's1-status-bad' : 's1-status-ok');
      render();
      return { pdf: pdfAsset, transcript: trAsset, video: vidAsset };
    }

    async function uploadAssetFile(kind, file) {
      if (!trackId) {
        const msg = '请先新建或选择课程空间后再上传文件';
        setSlotError(kind, msg);
        return setNote(msg, 's1-status-bad');
      }
      if (!file) return null;
      captureFormFromDom();
      const source = sourceContext();
      setNote(`上传中：${file.name}…`);
      try {
        const asset = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/assets/upload`, {
          method: 'POST',
          headers: buildUploadHeaders(kind, file.name),
          body: file,
        });
        if (!isCurrentSource(source)) return null;
        selectedAssets[kind] = asset.asset_id;
        setSlotError(kind, '');
        if (!formDraft.title && kind === 'pdf' && asset.display_name) {
          formDraft.title = String(asset.display_name).replace(/\.[^.]+$/, '');
        }
        if (await loadTrackData(source.trackId) === false || !isCurrentSource(source)) return null;
        setNote(`已上传 ${asset.display_name}`, 's1-status-ok');
        render();
        return asset;
      } catch (err) {
        if (!isCurrentSource(source)) return null;
        const msg = `上传失败（${err.message || err}）。请检查文件格式与大小后重试`;
        setSlotError(kind, msg);
        setNote(msg, 's1-status-bad');
        return null;
      }
    }

    async function createTrack(rawId, title, summary) {
      captureFormFromDom();
      const id = slugifyTrackId(rawId || title);
      const created = await apiJson('/api/workspaces/code/tracks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_id: id, title: String(title || id).trim(), summary: String(summary || '').trim() }),
      });
      tracks = [...tracks, created];
      selectedAssets = { pdf: '', transcript: '', video: '' };
      await loadTrackData(created.track_id);
      callbacks.onTracksChanged?.(tracks);
      setNote(`已新建「${created.title}」`, 's1-status-ok');
      render();
      return created;
    }

    async function acceptIngestResult(res, source = sourceContext()) {
      if (!isCurrentSource(source)) return res;
      trackedStatuses.set(res.lec_id, res);
      if (!currentLecId || !['running'].includes(trackedStatuses.get(currentLecId)?.status)) {
        currentLecId = res.lec_id;
      }
      currentStatus = trackedStatuses.get(currentLecId) || res;
      syncStageTimer(res);
      setNote('');
      if (res.status === 'draft_ready') {
        const fw = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/lectures/${encodeURIComponent(res.lec_id)}/framework?draft`);
        if (!isCurrentSource(source)) return res;
        setDraftFramework(res.lec_id, fw);
        await loadTrackData(source.trackId);
        if (!isCurrentSource(source)) return res;
        renderProgressOnly();
        return res;
      }
      renderProgressOnly();
      schedulePoll(1000);
      return res;
    }

    async function startIngest(payload) {
      if (!trackId || trackId === 'studyone-code') {
        throw new Error('请先新建或选择课程空间');
      }
      captureFormFromDom();
      const source = sourceContext();
      publishedResult = null;
      pollErrorCount = 0;
      let res;
      try {
        res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(trackId)}/lectures/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        if (!isCurrentSource(source)) return null;
        if (err.status === 409 && err.code === 'ingest_active') {
          await loadTrackData(source.trackId);
          if (!isCurrentSource(source)) return null;
          await restoreRelevantLecture();
          if (!isCurrentSource(source)) return null;
          setNote('该讲次正在后台运行，已为你恢复实时进度', 's1-muted');
          return currentStatus;
        }
        throw err;
      }
      return await acceptIngestResult(res, source);
    }

    async function pollOnce() {
      if (!trackId) return null;
      const source = sourceContext();
      const ids = Array.from(trackedStatuses.keys());
      if (currentLecId && !ids.includes(currentLecId)) ids.unshift(currentLecId);
      if (!ids.length) return null;

      let newlyDraftId = '';
      let primaryStatus = null;
      for (const lid of ids) {
        const prev = trackedStatuses.get(lid);
        // Skip re-polling already-terminal cards unless it is the single active focus card
        if (prev && ids.length > 1 && ['cancelled', 'failed', 'interrupted'].includes(prev.status) && lid !== currentLecId) {
          continue;
        }
        const st = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/lectures/${encodeURIComponent(lid)}/status`);
        if (!isCurrentSource(source)) return null;
        trackedStatuses.set(lid, st);
        syncStageTimer(st);
        if (lid === currentLecId) primaryStatus = st;
        if (st.status === 'draft_ready') {
          const sameLoaded = Boolean(draftFramework && draftLecId === lid
            && (!st.draft_version || draftFramework.draft_version === st.draft_version));
          if (!sameLoaded && (!draftFramework || draftLecId === lid) && (!newlyDraftId || lid === currentLecId)) {
            newlyDraftId = lid;
          }
        }
      }
      pollErrorCount = 0;
      if (!primaryStatus) primaryStatus = trackedStatuses.get(ids[0]) || null;
      currentStatus = primaryStatus;

      if (newlyDraftId) {
        const fw = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/lectures/${encodeURIComponent(newlyDraftId)}/framework?draft`);
        if (!isCurrentSource(source)) return null;
        setDraftFramework(newlyDraftId, fw);
        await loadTrackData(source.trackId);
        if (!isCurrentSource(source)) return null;
      }
      if (hasAnyActiveJob()) {
        ensureTickTimer();
      } else {
        stopTimers();
      }
      setNote('');
      renderProgressOnly();
      notifyQueueState();
      return currentStatus;
    }

    function schedulePoll(delayMs = 1000) {
      const source = sourceContext();
      if (pollTimer && typeof global.clearTimeout === 'function') {
        global.clearTimeout(pollTimer);
      }
      pollTimer = null;
      if (!hasAnyActiveJob()) {
        stopTimers();
        return;
      }
      ensureTickTimer();
      if (typeof global.setTimeout === 'function') {
        pollTimer = global.setTimeout(async () => {
          if (!isCurrentSource(source)) return;
          try {
            await pollOnce();
            if (isCurrentSource(source) && hasAnyActiveJob()) schedulePoll(1000);
          } catch (err) {
            if (!isCurrentSource(source)) return;
            pollErrorCount += 1;
            if (pollErrorCount <= 5) {
              schedulePoll(Math.min(5000, 1200 * pollErrorCount));
            } else {
              stopTimers();
              setNote('连接中断，请重试', 's1-status-bad');
              renderProgressOnly();
            }
          }
        }, delayMs);
      }
    }

    async function cancelIngest(lecId = currentLecId) {
      if (!trackId || !lecId) return null;
      const source = sourceContext();
      if (!trackedStatuses.has(lecId) && !lectures.some(l => l.lec_id === lecId)) return null;
      const res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/lectures/${encodeURIComponent(lecId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!isCurrentSource(source)) return res;
      trackedStatuses.set(lecId, res);
      if (lecId === currentLecId) currentStatus = res;
      syncStageTimer(res);
      renderProgressOnly();
      if (hasAnyActiveJob()) schedulePoll(1000);
      return res;
    }

    async function retryIngest(lecId = currentLecId, opts = {}) {
      if (!trackId || !lecId) return null;
      const source = sourceContext();
      const retryToken = `retry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const body = { retry_token: retryToken };
      if (opts.scope) body.scope = opts.scope;
      const res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(trackId)}/lectures/${encodeURIComponent(lecId)}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!isCurrentSource(source)) return res;
      currentLecId = lecId;
      trackedStatuses.set(lecId, res);
      currentStatus = res;
      if (draftLecId === lecId) {
        setDraftFramework('', null);
      }
      publishedResult = null;
      pollErrorCount = 0;
      syncStageTimer(res);
      setNote('');
      renderProgressOnly();
      schedulePoll(1000);
      return res;
    }

    async function publishFramework(stageId, selectedNodeIds) {
      const targetLecId = draftLecId || currentLecId;
      if (!trackId || !targetLecId || !draftFramework) return null;
      const source = sourceContext();
      const keepSet = new Set(selectedNodeIds);
      const allDraftIds = new Set((draftFramework.nodes || []).map(n => n.node_id));
      const nodes = (draftFramework.nodes || []).filter(n => keepSet.has(n.node_id));
      if (!nodes.length) throw new Error('请至少保留一个知识点');
      // Keep both intra-lecture edges (both in keepSet) and cross-lecture prerequisite edges (from existing published node -> kept node).
      const edges = (draftFramework.edges || []).filter(e =>
        keepSet.has(e.to) && (keepSet.has(e.from) || !allDraftIds.has(e.from))
      );
      const rec = draftFramework.stage_recommendation || {};
      const finalStageId = String(rec.stage_id || draftFramework.recommended_stage_id || stageId || publishStageId || 'stage-1').trim() || 'stage-1';
      const bodyPayload = {
        expected_draft_version: draftFramework.draft_version,
        stage_id: finalStageId,
        nodes,
        edges,
      };
      if (rec.stage_title || draftFramework.recommended_stage_title) {
        bodyPayload.stage_title = rec.stage_title || draftFramework.recommended_stage_title;
      }
      if (rec.stage_reason || draftFramework.stage_reason) {
        bodyPayload.stage_reason = rec.stage_reason || draftFramework.stage_reason;
      }
      const res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/lectures/${encodeURIComponent(targetLecId)}/confirm-framework`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      if (!isCurrentSource(source)) return res;
      trackedStatuses.delete(targetLecId);
      setDraftFramework('', null);
      publishedResult = { trackId: source.trackId, lecId: targetLecId, res };
      draftKey = `published:${targetLecId}`;
      if (await loadTrackData(source.trackId) === false || !isCurrentSource(source)) return res;
      await callbacks.onPublished?.(source.trackId, targetLecId, res);
      if (isCurrentSource(source)) renderProgressOnly(true);
      return res;
    }

    // ---- Box A: Smart Quick Import (Auto-matched or pairing list ONLY, no folder nav) ----
    function renderQuickImportMarkup() {
      const data = quickBox.data;
      const roots = Array.isArray(data?.roots) ? data.roots : [];
      const quick = Array.isArray(data?.quick_lectures) ? data.quick_lectures : [];
      const courses = Array.from(new Set(quick.map(item => item.course).filter(Boolean)));

      let bodyHtml = '';
      if (quickBox.open) {
        if (quickBox.loading && !data) {
          bodyHtml = '<div class="s1-quick-status s1-muted">扫描中…</div>';
        } else if (quickBox.error) {
          bodyHtml = `<div class="s1-ingest-error-box">${esc(quickBox.error)}</div>`;
        } else if (quickBox.loaded && !roots.length) {
          bodyHtml = `
            <div class="s1-browser-empty" style="margin-top:8px">
              <span class="s1-muted">未配置授权目录</span>
              <button type="button" class="s1-btn s1-btn-sm s1-btn-primary" data-quick-open-settings>前往设置</button>
            </div>
          `;
        } else if (quick.length) {
          bodyHtml = `
            <div class="s1-quick-lectures" style="margin-top:8px">
              <div class="s1-quick-list">
                ${quick.map((item, idx) => {
                  const parts = ['PDF', item.transcript_path ? '逐字稿' : null, item.video_path ? '录像' : null].filter(Boolean);
                  return `
                    <div class="s1-quick-row">
                      <div class="s1-quick-info">
                        ${courses.length > 1 && item.course ? `<span class="s1-src-badge">${esc(item.course)}</span>` : ''}
                        <strong>${esc(item.title)}</strong>
                        <small class="s1-muted">${esc(parts.join(' · '))}</small>
                        ${item.match_source === 'auto' ? '<span class="s1-src-badge">自动匹配</span>' : ''}
                      </div>
                      <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-quick-lec="${idx}">一键填入</button>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          `;
        } else if (quickBox.loaded) {
          bodyHtml = '<div class="s1-quick-status s1-muted">未匹配到讲次</div>';
        }
      }

      return `
        <div class="s1-quick-import-card" id="s1-quick-import-card">
          <div class="s1-quick-card-head">
            <div style="display:flex;align-items:center;gap:8px">
              <strong>快速一键导入整讲</strong>
              ${quick.length ? `<span class="s1-src-badge">${quick.length} 讲</span>` : ''}
            </div>
            <div style="display:flex;gap:6px;align-items:center">
              ${quickBox.open ? '<button type="button" class="s1-btn s1-btn-sm" id="s1-quick-import-refresh">刷新</button>' : ''}
              <button type="button" class="s1-btn s1-btn-sm" id="s1-quick-import-toggle">
                ${quickBox.open ? '收起' : '展开'}
              </button>
            </div>
          </div>
          ${bodyHtml}
        </div>
      `;
    }

    function bindQuickImportEvents(slotEl) {
      if (!slotEl) return;
      slotEl.querySelector?.('#s1-quick-import-toggle')?.addEventListener('click', () => {
        if (quickBox.open) {
          quickBox.open = false;
          renderQuickImportSlot();
        } else {
          void browseQuickImport(null);
        }
      });
      slotEl.querySelector?.('#s1-quick-import-refresh')?.addEventListener('click', () => {
        void browseQuickImport(null);
      });
      slotEl.querySelector?.('[data-quick-open-settings]')?.addEventListener('click', () => {
        global.StudyOneSettings?.open?.({ tab: 'extras', focusCourseRoots: true });
      });
      slotEl.querySelectorAll?.('[data-quick-lec]').forEach(btn => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.quickLec);
          const item = quickBox.data?.quick_lectures?.[idx];
          if (item) void batchLinkQuickLecture(item);
        });
      });
    }

    function renderQuickImportSlot() {
      const slot = modalEl?.querySelector?.('#s1-quick-import-slot');
      if (!slot) return;
      slot.innerHTML = renderQuickImportMarkup();
      bindQuickImportEvents(slot);
    }

    // ---- Box B: Fixed-Height Compact Inline Folder/File Picker inside Each Asset Slot ----
    function renderSlotPickerMarkup(kind) {
      if (slotPicker.kind !== kind) return '';
      if (slotPicker.loading && !slotPicker.data) {
        return `<div class="s1-slot-picker is-loading" data-active-picker="${esc(kind)}"><div class="s1-slot-picker-body"><span class="s1-muted">读取中…</span></div></div>`;
      }
      if (slotPicker.error) {
        return `<div class="s1-slot-picker" data-active-picker="${esc(kind)}"><div class="s1-slot-picker-body"><div class="s1-ingest-error-box" style="margin:0">${esc(slotPicker.error)}</div></div></div>`;
      }
      const data = slotPicker.data;
      const roots = Array.isArray(data?.roots) ? data.roots : [];
      if (!roots.length) {
        return `
          <div class="s1-slot-picker" data-active-picker="${esc(kind)}">
            <div class="s1-slot-picker-body">
              <div class="s1-browser-empty">
                <span class="s1-muted">未配置授权目录</span>
                <button type="button" class="s1-btn s1-btn-sm s1-btn-primary" data-slot-open-settings>前往设置</button>
              </div>
            </div>
          </div>
        `;
      }
      if (!data?.current) {
        return `
          <div class="s1-slot-picker" data-active-picker="${esc(kind)}">
            <div class="s1-slot-picker-nav">
              <span class="s1-muted s1-picker-path">授权目录</span>
              <button type="button" class="s1-btn s1-btn-sm" data-slot-picker-close>收起</button>
            </div>
            <div class="s1-slot-picker-body">
              <div class="s1-slot-dir-row">
                ${roots.map(r => `<button type="button" class="s1-folder-chip" data-slot-dir="${esc(r.path)}">📁 ${esc(r.name)}</button>`).join('')}
              </div>
            </div>
          </div>
        `;
      }
      const dirs = Array.isArray(data.dirs) ? data.dirs : [];
      const files = Array.isArray(data.files) ? data.files : [];
      const dirChips = dirs.map(d =>
        `<button type="button" class="s1-folder-chip" data-slot-dir="${esc(d.path)}">📁 ${esc(d.name)}</button>`
      ).join('');
      const fileRows = files.map(f => `
        <button type="button" class="s1-slot-file-btn" data-slot-file="${esc(f.path)}">
          <span>📄 ${esc(f.name)}</span>
          ${f.size_bytes ? `<small class="s1-muted">${esc(formatBytes(f.size_bytes))}</small>` : ''}
        </button>
      `).join('');

      return `
        <div class="s1-slot-picker${slotPicker.loading ? ' is-loading' : ''}" data-active-picker="${esc(kind)}">
          <div class="s1-slot-picker-nav">
            ${data.parent ? `<button type="button" class="s1-btn s1-btn-sm" data-slot-dir="${esc(data.parent)}">↑ 上一级</button>` : ''}
            ${roots.length > 1 ? '<button type="button" class="s1-btn s1-btn-sm" data-slot-roots>根目录</button>' : ''}
            <span class="s1-muted s1-picker-path" title="${esc(data.current)}">${esc(data.current)}</span>
            <button type="button" class="s1-btn s1-btn-sm" data-slot-picker-close>收起</button>
          </div>
          <div class="s1-slot-picker-body">
            ${dirChips ? `<div class="s1-slot-dir-row">${dirChips}</div>` : ''}
            ${fileRows ? `<div class="s1-slot-file-list">${fileRows}</div>` : (!dirChips ? '<div class="s1-muted" style="font-size:12px">无匹配文件</div>' : '')}
          </div>
        </div>
      `;
    }

    function bindSlotPickerEvents(container, kind) {
      if (!container) return;
      container.querySelector?.('[data-slot-picker-close]')?.addEventListener('click', () => {
        slotPicker.kind = null;
        renderSlotPicker(kind);
      });
      container.querySelector?.('[data-slot-open-settings]')?.addEventListener('click', () => {
        global.StudyOneSettings?.open?.({ tab: 'extras', focusCourseRoots: true });
      });
      container.querySelector?.('[data-slot-roots]')?.addEventListener('click', () => {
        void browseSlotFolder(kind, null, { autoEnterSingleRoot: false });
      });
      container.querySelectorAll?.('[data-slot-dir]').forEach(btn => {
        btn.addEventListener('click', () => void browseSlotFolder(kind, btn.dataset.slotDir));
      });
      container.querySelectorAll?.('[data-slot-file]').forEach(btn => {
        btn.addEventListener('click', () => void linkLocalAsset(kind, btn.dataset.slotFile));
      });
    }

    function renderSlotPicker(kind) {
      const toggleBtn = modalEl?.querySelector?.(`[data-asset-browse="${kind}"]`);
      if (toggleBtn) {
        toggleBtn.textContent = slotPicker.kind === kind ? '收起目录' : '选择文件';
      }
      const container = modalEl?.querySelector?.(`[data-slot-picker="${kind}"]`);
      if (!container) return;
      container.innerHTML = renderSlotPickerMarkup(kind);
      bindSlotPickerEvents(container, kind);
    }

    function renderAssetSlot(kind, label, required) {
      const list = assets.filter(a => a.kind === kind);
      const allowAutoPdf = kind === 'pdf' && formDraft.mode !== 'slides_only' && list.length > 0;
      const isAutoPdf = allowAutoPdf && selectedAssets.pdf === 'auto';
      const pickedAsset = isAutoPdf ? null : (list.find(a => a.asset_id === selectedAssets[kind]) || null);
      const baseOptions = [`<option value="">未选择</option>`];
      if (allowAutoPdf) {
        baseOptions.push(`<option value="auto"${isAutoPdf ? ' selected' : ''}>自动从全部 PDF 课件库匹配（共 ${list.length} 份）</option>`);
      }
      const options = baseOptions.concat(
        list.map(a => `<option value="${esc(a.asset_id)}"${selectedAssets[kind] === a.asset_id ? ' selected' : ''}>${esc(a.display_name)}</option>`)
      ).join('');
      const pickerOpen = slotPicker.kind === kind;
      const pathOpen = Boolean(pathOpenByKind[kind]);
      const errText = slotErrors[kind] || '';
      const existingSelectHtml = list.length
        ? `<label class="s1-asset-existing"><span class="s1-muted">已导入的文件</span><select data-asset-pick="${kind}">${options}</select></label>`
        : `<select data-asset-pick="${kind}" hidden><option value="">未选择</option></select>`;
      const pickedBadge = isAutoPdf
        ? `<span class="s1-asset-picked-name">已选：自动匹配本课程全部 PDF（${list.length} 份）</span>`
        : (pickedAsset ? `<span class="s1-asset-picked-name">已选：${esc(pickedAsset.display_name)}</span>` : '');
      return `
        <div class="s1-asset-slot" data-slot="${kind}">
          <div class="s1-asset-slot-head">
            <div>
              <strong>${esc(label)}${required ? ' *' : ''}</strong>
              ${pickedBadge}
            </div>
            <div class="s1-asset-slot-head-actions">
              ${existingSelectHtml}
              <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-asset-browse="${kind}">${pickerOpen ? '收起目录' : '选择文件'}</button>
              <label class="s1-text-link s1-upload-lbl">
                从电脑上传<input type="file" data-asset-file="${kind}"${kind === 'pdf' ? ' accept=".pdf" multiple' : ''} hidden>
              </label>
              <button type="button" class="s1-text-link" data-toggle-path="${kind}">粘贴路径</button>
            </div>
          </div>
          <div class="s1-asset-slot-row" data-path-row="${kind}"${pathOpen ? '' : ' hidden'}>
            <input type="text" data-asset-path="${kind}" placeholder="粘贴本机文件路径">
            <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-asset-link="${kind}">使用这个路径</button>
          </div>
          <div class="s1-status-bad s1-slot-error" data-slot-error="${kind}"${errText ? '' : ' hidden'}>${esc(errText)}</div>
          <div data-slot-picker="${kind}">${renderSlotPickerMarkup(kind)}</div>
        </div>
      `;
    }

    // ---- Ultra-clean Multi-Task Progress Stack (NO t0..p0 chips, NO "pairing matched" clutter) ----
    function renderSingleProgressCard(st) {
      if (!st) return '';
      const lid = st.lec_id || '';
      const info = summarizePipeline(st, phaseTimers.get(lid)?.start || 0);
      const pairing = st.pairing_status || st.pipeline?.pairing_status || '';
      const notes = st.pipeline?.pairing_notes || st.pairing_notes || [];
      const hasMismatch = pairing && pairing !== 'matched' && pairing !== 'unverified' && notes.length > 0;
      const isCancelling = st.status === 'cancelling';
      const isQueued = st.status === 'queued';
      const active = ['queued', 'running', 'cancelling'].includes(st.status);
      const canRetry = ['cancelled', 'interrupted', 'failed'].includes(st.status);
      const titleText = st.title || lid;

      if (info.isDone) {
        return `
          <div class="s1-ingest-done-card" data-prog-card="${esc(lid)}">
            <div class="s1-done-head">
              <strong>✓ ${esc(titleText)} 已完成</strong>
              ${draftLecId !== lid ? `<button type="button" class="s1-btn s1-btn-sm s1-btn-primary" data-prog-preview="${esc(lid)}">预览发布</button>` : ''}
            </div>
            ${hasMismatch ? `<div class="s1-muted" style="margin-top:4px;font-size:12px">${esc(notes.join('；'))}</div>` : ''}
          </div>
        `;
      }

      let stageText = `已完成 ${info.pct}%`;
      if (isCancelling) {
        stageText = '正在取消（不会执行）';
      } else if (isQueued) {
        stageText = '排队等待前序讲次完成';
      } else if (st.status === 'cancelled') {
        stageText = '已取消';
      } else if (info.stage === 'transcribe') {
        stageText = `阶段 1/4 · 正在使用本机 GPU 转录视频（总进度 ${info.pct}%）`;
      } else if (info.stage === 'prepare') {
        stageText = `阶段 1/4 · 正在解析课件与逐字稿（总进度 ${info.pct}%）`;
      } else if (info.stage === 'pass_a') {
        stageText = info.total > 0
          ? `阶段 2/4 · 分窗提取知识点（${info.completed}/${info.total}，总进度 ${info.pct}%）`
          : `阶段 2/4 · 分窗提取知识点（总进度 ${info.pct}%）`;
      } else if (info.stage === 'pass_b') {
        const sub = info.stageProg && info.stageProg.total > 0 ? `${info.stageProg.done}/${info.stageProg.total}，` : '';
        stageText = `阶段 3/4 · 关键帧视觉核对（${sub}总进度 ${info.pct}%）`;
      } else if (info.stage === 'pass_c_outline' || info.stage === 'pass_c') {
        stageText = `阶段 4/4 · 正在编排知识框架大纲（总进度 ${info.pct}%）`;
      } else if (info.stage === 'pass_c_exercises') {
        stageText = `阶段 4/4 · ${info.stageLabel || '正在生成练习题'}（总进度 ${info.pct}%）`;
      }

      const errorBox = st.status === 'failed'
        ? `<div class="s1-ingest-error-box">${esc(st.error || '构建失败，请重试')}</div>`
        : '';

      return `
        <div class="s1-ingest-progress" data-prog-card="${esc(lid)}">
          <div class="s1-ingest-prog-head">
            <strong>${esc(titleText)}</strong>
            <div style="display:flex;gap:6px;align-items:center">
              ${st.status === 'running' ? `<span class="s1-stage-timer" id="s1-stage-elapsed" data-stage-elapsed="${esc(lid)}">${esc(formatDuration(info.elapsedSec))}</span>` : ''}
              ${isCancelling ? '<button type="button" class="s1-btn s1-btn-sm" disabled>取消中…</button>' : ''}
              ${(active && !isCancelling) ? `<button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-prog-cancel="${esc(lid)}">取消</button>` : ''}
              ${canRetry ? `<button type="button" class="s1-btn s1-btn-sm s1-btn-primary" data-prog-retry="${esc(lid)}">断点重试</button>` : ''}
            </div>
          </div>
          <div class="s1-prog-meta">
            <span>${esc(stageText)}</span>
            <span>${info.pct}%</span>
          </div>
          <div class="s1-prog-bar"><div class="s1-prog-bar-fill" style="width:${info.pct}%"></div></div>
          ${active ? '<p class="s1-muted" style="margin:6px 0 0;font-size:12.5px">可以关闭窗口，构建会在后台继续，进度见顶栏「任务」</p>' : ''}
          ${hasMismatch ? `<div class="s1-muted" style="font-size:12px">${esc(notes.join('；'))}</div>` : ''}
          ${errorBox}
        </div>
      `;
    }

    function renderProgressBlock() {
      const list = Array.from(trackedStatuses.values());
      if (!list.length && currentStatus) list.push(currentStatus);
      if (!list.length) return '';
      const order = { running: 0, queued: 1, cancelling: 2, draft_ready: 3, failed: 4, interrupted: 5, cancelled: 6 };
      list.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
      return `<div class="s1-prog-stack">${list.map(renderSingleProgressCard).join('')}</div>`;
    }

    function renderDraftPreview() {
      if (publishedResult && !draftFramework) {
        return `
          <div class="s1-publish-done">
            <strong>已发布到技能树</strong>
            <button type="button" class="s1-btn s1-btn-primary" id="s1-ingest-start-learning">开始学习</button>
          </div>
        `;
      }
      if (!draftFramework) return '';
      const nodes = Array.isArray(draftFramework.nodes) ? draftFramework.nodes : [];
      const edges = Array.isArray(draftFramework.edges) ? draftFramework.edges : [];
      const selectedCount = nodes.filter(n => selectedDraftNodeIds.has(n.node_id)).length;
      const rec = draftFramework.stage_recommendation || {};
      const stageId = rec.stage_id || draftFramework.recommended_stage_id || publishStageId || 'stage-1';
      const stageTitle = rec.stage_title || draftFramework.recommended_stage_title || stageId;
      const stageReason = rec.stage_reason || draftFramework.stage_reason || '';
      const prereqLinks = Array.isArray(rec.prereq_links) ? rec.prereq_links : [];
      const nodeTitleById = new Map(nodes.map(n => [n.node_id, n.title]));
      for (const link of prereqLinks) {
        if (link.from_id && link.from_title) nodeTitleById.set(link.from_id, `${link.from_title}（已有）`);
      }
      const prereqsByNode = new Map();
      for (const e of edges) {
        const label = nodeTitleById.get(e.from);
        if (!label) continue;
        if (!prereqsByNode.has(e.to)) prereqsByNode.set(e.to, []);
        prereqsByNode.get(e.to).push(label);
      }
      const draftTitle = draftFramework.title ? `「${draftFramework.title}」` : '';
      return `
        <div class="s1-draft-preview">
          <div class="s1-draft-head">
            <strong>${esc(draftTitle)}知识框架预览（已选 <span id="s1-draft-selected-count">${selectedCount}</span> / ${nodes.length} 个知识点）</strong>
          </div>
          <div class="s1-draft-stage-box">
            <div class="s1-draft-stage-head">
              <span class="s1-muted">AI 判定阶段：</span>
              <strong>${esc(stageTitle)}</strong>
            </div>
            ${stageReason ? `<div class="s1-muted">${esc(stageReason)}</div>` : ''}
            ${prereqLinks.length ? `<div class="s1-muted">衔接已有前置：${esc(prereqLinks.map(l => `${l.from_title} → ${l.to_title}`).join('；'))}</div>` : ''}
          </div>
          <div class="s1-draft-nodes">
            ${nodes.map(n => {
              const span = Array.isArray(n.video_span) ? `${Math.round(n.video_span[0])}s–${Math.round(n.video_span[1])}s` : '';
              const isChecked = selectedDraftNodeIds.has(n.node_id);
              const pres = prereqsByNode.get(n.node_id) || [];
              return `<label class="s1-draft-node">
                <input type="checkbox" data-pub-node="${esc(n.node_id)}"${isChecked ? ' checked' : ''}>
                <div>
                  <strong>${esc(n.title)}</strong> <small class="s1-muted">${(n.steps || []).length} 步 · ${(n.exercises || []).length} 题${span ? ` · ${esc(span)}` : ''}</small>
                  <div class="s1-muted">${esc(n.summary || '')}</div>
                  ${pres.length ? `<div class="s1-draft-prereq-line">前置：${esc(pres.join('、'))}</div>` : ''}
                </div>
              </label>`;
            }).join('')}
          </div>
          <button type="button" class="s1-btn s1-btn-primary" id="s1-publish-confirm">发布到技能树</button>
        </div>
      `;
    }

    function bindProgressAndDraftEvents(container) {
      if (!container) return;
      const source = sourceContext();
      container.querySelectorAll?.('[data-prog-cancel]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!isCurrentSource(source)) return;
          try { await cancelIngest(btn.dataset.progCancel); } catch (err) {
            if (isCurrentSource(source)) setNote('取消失败：' + (err.message || err), 's1-status-bad');
          }
        });
      });
      container.querySelectorAll?.('[data-prog-retry]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!isCurrentSource(source)) return;
          try { await retryIngest(btn.dataset.progRetry); } catch (err) {
            if (isCurrentSource(source)) setNote('重试失败：' + (err.message || err), 's1-status-bad');
          }
        });
      });
      container.querySelectorAll?.('[data-prog-preview]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!isCurrentSource(source)) return;
          const lid = btn.dataset.progPreview;
          try {
            const fw = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(source.trackId)}/lectures/${encodeURIComponent(lid)}/framework?draft`);
            if (!isCurrentSource(source)) return;
            setDraftFramework(lid, fw);
            renderProgressOnly(true);
          } catch (err) {
            if (isCurrentSource(source)) setNote('加载草稿失败：' + (err.message || err), 's1-status-bad');
          }
        });
      });
      container.querySelectorAll?.('[data-pub-node]').forEach(cb => {
        cb.addEventListener('change', () => {
          const nid = cb.dataset.pubNode;
          if (cb.checked) selectedDraftNodeIds.add(nid);
          else selectedDraftNodeIds.delete(nid);
          const countEl = container.querySelector?.('#s1-draft-selected-count');
          if (countEl) countEl.textContent = String(selectedDraftNodeIds.size);
        });
      });
      container.querySelector?.('#s1-publish-confirm')?.addEventListener('click', async () => {
        if (!isCurrentSource(source)) return;
        const checked = Array.from(selectedDraftNodeIds);
        try {
          await publishFramework(publishStageId || 'stage-1', checked);
        } catch (err) {
          if (isCurrentSource(source)) setNote('发布失败：' + (err.message || err), 's1-status-bad');
        }
      });
      container.querySelector?.('#s1-ingest-start-learning')?.addEventListener('click', async () => {
        const info = publishedResult;
        close();
        if (info) {
          await callbacks.onStartLearning?.(info.trackId, info.lecId, info.res);
        }
      });
    }

    function renderProgressOnly(forceDraft = false) {
      const root = modalEl;
      if (!root || activeTab !== 'ingest') return;
      renderStepsHeader();
      const startBtn = root.querySelector?.('#s1-ingest-start-btn');
      if (startBtn) {
        const inStep4 = Boolean(draftFramework || publishedResult);
        startBtn.classList?.toggle?.('s1-btn-primary', !inStep4);
        startBtn.classList?.toggle?.('s1-btn-outline', inStep4);
      }
      const progSlot = root.querySelector?.('#s1-ingest-progress-slot');
      const draftSlot = root.querySelector?.('#s1-draft-preview-slot');
      if (!progSlot && !draftSlot) {
        render();
        return;
      }
      if (progSlot) {
        progSlot.innerHTML = renderProgressBlock();
        bindProgressAndDraftEvents(progSlot);
      }
      if (draftSlot && (forceDraft || renderedDraftKey !== draftKey)) {
        renderedDraftKey = draftKey;
        draftSlot.innerHTML = renderDraftPreview();
        bindProgressAndDraftEvents(draftSlot);
      }
    }

    function render() {
      const root = ensureModal();
      if (!root) return;
      root.querySelectorAll?.('[data-ingest-tab]').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.ingestTab === activeTab);
      });
      renderStepsHeader();
      const body = root.querySelector?.('#s1-ingest-body');
      if (!body) return;

      const courseTracks = tracks.filter(t => !t.builtin && t.track_id !== 'studyone-code');
      const trackOpts = courseTracks.map(t =>
        `<option value="${esc(t.track_id)}"${t.track_id === trackId ? ' selected' : ''}>${esc(t.title)}</option>`
      ).join('');

      if (activeTab === 'manage') {
        const statusText = l => {
          const isPublished = Boolean(l.published_version);
          const hasNewerDraft = l.status === 'draft_ready' && l.draft_version
            && (!isPublished || (l.published_draft_version && l.draft_version !== l.published_draft_version));
          if (isPublished && !hasNewerDraft) return '已发布';
          if (l.status === 'draft_ready') return isPublished ? '有新草稿待发布' : '待发布';
          const map = { running: '构建中', queued: '排队中', cancelling: '取消中', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
          return map[l.status] || l.status;
        };
        const lecRows = lectures.length
          ? lectures.map(l => {
            const isPublished = Boolean(l.published_version);
            const hasNewerDraft = l.status === 'draft_ready' && l.draft_version
              && (!isPublished || (l.published_draft_version && l.draft_version !== l.published_draft_version));
            const canRetry = ['failed', 'cancelled', 'interrupted'].includes(l.status);
            const canRegenEx = (isPublished || l.status === 'draft_ready') && !['queued', 'running', 'cancelling'].includes(l.status);
            return `
            <div class="s1-manage-row">
              <div>
                <strong>${esc(l.title || l.lec_id)}</strong>
                <small class="s1-muted"> · ${esc(statusText(l))}</small>
              </div>
              <div style="display:flex;gap:6px">
                ${isPublished ? `<button type="button" class="s1-btn s1-btn-sm ${hasNewerDraft ? 's1-btn-outline' : 's1-btn-primary'}" data-m-learn="${esc(l.lec_id)}">开始学习</button>` : ''}
                ${hasNewerDraft ? `<button type="button" class="s1-btn s1-btn-sm s1-btn-primary" data-m-preview="${esc(l.lec_id)}">预览并发布</button>` : ''}
                <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-m-rename-lec="${esc(l.lec_id)}" data-m-rename-title="${esc(l.title || '')}">重命名</button>
                ${canRegenEx ? `<button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-m-regen-ex="${esc(l.lec_id)}">重出练习</button>` : ''}
                ${canRetry ? `<button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-m-retry="${esc(l.lec_id)}">断点重试</button>` : ''}
              </div>
            </div>`;
          }).join('')
          : '<p class="s1-muted">暂无已导入讲次</p>';

        const kindGroups = [
          { kind: 'pdf', label: 'PDF 课件' },
          { kind: 'video', label: '视频录像' },
          { kind: 'transcript', label: '逐字稿 / 字幕' },
        ];
        const knownKinds = new Set(kindGroups.map(g => g.kind));
        const extraAssets = assets.filter(a => !knownKinds.has(a.kind));
        const renderAssetRow = a => `
          <div class="s1-manage-row">
            <span>${esc(a.display_name)}${a.page_count ? ` <small class="s1-muted">${esc(a.page_count)} 页</small>` : ''}</span>
            <div style="display:flex;gap:6px">
              <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-m-rename-asset="${esc(a.asset_id)}" data-m-rename-name="${esc(a.display_name || '')}">重命名</button>
              <button type="button" class="s1-btn s1-btn-sm" data-m-del-asset="${esc(a.asset_id)}">${a.source_type === 'linked' ? '移除引用' : '删除'}</button>
            </div>
          </div>`;
        const groupSections = kindGroups
          .map(g => ({ ...g, items: assets.filter(a => a.kind === g.kind) }))
          .concat(extraAssets.length ? [{ kind: 'other', label: '其他资产', items: extraAssets }] : [])
          .filter(g => g.items.length > 0);
        const assetRows = groupSections.length
          ? groupSections.map(g => `
            <details class="s1-manage-group" data-asset-group="${esc(g.kind)}" style="border:1px solid var(--s1-line,#e5e7eb);border-radius:8px;padding:6px 10px;margin-bottom:8px">
              <summary style="cursor:pointer;font-weight:600;font-size:13px;display:flex;justify-content:space-between;align-items:center">
                <span>${esc(g.label)}</span>
                <span class="s1-muted" style="font-weight:400;font-size:12px">${g.items.length} 项</span>
              </summary>
              <div style="margin-top:8px">${g.items.map(renderAssetRow).join('')}</div>
            </details>`).join('')
          : '<p class="s1-muted">暂无资产</p>';

        body.innerHTML = `
          <div class="s1-ingest-section">
            <label class="s1-field-col" style="max-width:300px">
              <span>课程空间</span>
              <select id="s1-manage-track">${trackOpts || '<option value="">无课程空间</option>'}</select>
            </label>
          </div>
          <h4>已导入讲次</h4>
          <div class="s1-manage-list">${lecRows}</div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:14px;gap:8px">
            <h4 style="margin:0">课程课件库与已登记资产</h4>
            <label class="s1-btn s1-btn-sm s1-btn-outline" style="cursor:pointer">
              ＋ 批量上传 PDF 课件<input type="file" id="s1-manage-pdf-upload" accept=".pdf" multiple hidden>
            </label>
          </div>
          <div class="s1-manage-list">${assetRows}</div>
          <p class="${esc(statusCls)}" id="s1-ingest-note" role="status" aria-live="polite">${esc(statusMsg)}</p>
        `;
        const manageSource = sourceContext();
        body.querySelector?.('#s1-manage-track')?.addEventListener('change', async e => {
          if (await loadTrackData(e.target.value) === false) return;
          render();
        });
        body.querySelectorAll?.('[data-m-learn]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            const lid = btn.dataset.mLearn;
            const tid = manageSource.trackId;
            close();
            await callbacks.onStartLearning?.(tid, lid);
          });
        });
        body.querySelectorAll?.('[data-m-preview]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            const lid = btn.dataset.mPreview;
            try {
              publishedResult = null;
              setDraftFramework('', null);
              renderedDraftKey = '';
              currentLecId = lid;
              const fw = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(manageSource.trackId)}/lectures/${encodeURIComponent(lid)}/framework?draft`);
              if (!isCurrentSource(manageSource)) return;
              setDraftFramework(lid, fw);
              activeTab = 'ingest';
              render();
              modalEl?.querySelector?.('#s1-draft-preview-slot')?.scrollIntoView?.({ behavior: 'auto', block: 'start' });
            } catch (err) {
              if (isCurrentSource(manageSource)) setNote('加载草稿失败：' + (err.message || err), 's1-status-bad');
            }
          });
        });
        body.querySelectorAll?.('[data-m-regen-ex]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            activeTab = 'ingest';
            render();
            await retryIngest(btn.dataset.mRegenEx, { scope: 'exercises' });
          });
        });
        body.querySelectorAll?.('[data-m-retry]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            activeTab = 'ingest';
            render();
            await retryIngest(btn.dataset.mRetry);
          });
        });
        body.querySelectorAll?.('[data-m-rename-lec]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            const lid = btn.dataset.mRenameLec;
            const current = btn.dataset.mRenameTitle || '';
            const next = typeof global.prompt === 'function' ? global.prompt('请输入新的讲次名称（不会改动磁盘原文件名）：', current) : null;
            if (!next || !next.trim() || next.trim() === current || !isCurrentSource(manageSource)) return;
            try {
              await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(manageSource.trackId)}/lectures/${encodeURIComponent(lid)}/rename`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: next.trim(), rename_video: true }),
              });
              if (await loadTrackData(manageSource.trackId) === false || !isCurrentSource(manageSource)) return;
              setNote(`已重命名为「${next.trim()}」`, 's1-status-ok');
              render();
            } catch (err) {
              if (isCurrentSource(manageSource)) setNote('重命名失败：' + (err.message || err), 's1-status-bad');
            }
          });
        });
        body.querySelectorAll?.('[data-m-rename-asset]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            const aid = btn.dataset.mRenameAsset;
            const current = btn.dataset.mRenameName || '';
            const next = typeof global.prompt === 'function' ? global.prompt('请输入新的资产显示名称（不会改动磁盘原文件名）：', current) : null;
            if (!next || !next.trim() || next.trim() === current || !isCurrentSource(manageSource)) return;
            try {
              await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(manageSource.trackId)}/assets/${encodeURIComponent(aid)}/rename`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ display_name: next.trim() }),
              });
              if (await loadTrackData(manageSource.trackId) === false || !isCurrentSource(manageSource)) return;
              setNote(`已将资产显示名更新为「${next.trim()}」`, 's1-status-ok');
              render();
            } catch (err) {
              if (isCurrentSource(manageSource)) setNote('重命名失败：' + (err.message || err), 's1-status-bad');
            }
          });
        });
        body.querySelector?.('#s1-manage-pdf-upload')?.addEventListener('change', async e => {
          if (!isCurrentSource(manageSource)) return;
          const files = [...(e.target.files || [])];
          if (!files.length) return;
          setNote(`正在上传 ${files.length} 份 PDF 课件到本课程课件库…`, 's1-muted');
          let okCount = 0;
          for (const file of files) {
            if (!isCurrentSource(manageSource)) return;
            try {
              const uploaded = await uploadAssetFile('pdf', file);
              if (uploaded) okCount += 1;
            } catch { /* error already shown by uploadAssetFile */ }
          }
          if (!isCurrentSource(manageSource)) return;
          if (okCount) setNote(`已成功上传 ${okCount} / ${files.length} 份 PDF 到课程课件库`, 's1-status-ok');
          render();
        });
        body.querySelectorAll?.('[data-m-del-asset]').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!isCurrentSource(manageSource)) return;
            try {
              await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(manageSource.trackId)}/assets/${encodeURIComponent(btn.dataset.mDelAsset)}`, {
                method: 'DELETE',
              });
              if (await loadTrackData(manageSource.trackId) === false || !isCurrentSource(manageSource)) return;
              setNote('已移除', 's1-status-ok');
              render();
            } catch (err) {
              if (isCurrentSource(manageSource)) setNote('删除失败：' + (err.message || err), 's1-status-bad');
            }
          });
        });
        return;
      }

      const isSlidesOnly = formDraft.mode === 'slides_only';
      const trackFieldControl = courseTracks.length
        ? `<select id="s1-ingest-track">${trackOpts}<option value="__create__">＋ 新建课程空间…</option></select>`
        : '<button type="button" class="s1-select-like-btn" id="s1-open-new-track">＋ 新建课程空间</button>';

      const inStep4 = Boolean(draftFramework || publishedResult);
      body.innerHTML = `
        <div class="s1-ingest-section">
          <div class="s1-ingest-grid-2">
            <label class="s1-field-col">
              <span>课程空间</span>
              ${trackFieldControl}
            </label>
            <label class="s1-field-col">
              <span>导入模式</span>
              <select id="s1-ingest-mode">
                <option value="transcript_slides"${formDraft.mode === 'transcript_slides' ? ' selected' : ''}>逐字稿 + 课件 + 录像</option>
                <option value="video_slides"${formDraft.mode === 'video_slides' ? ' selected' : ''}>仅本地录像 + 课件（GPU 自动转录）</option>
                <option value="slides_only"${formDraft.mode === 'slides_only' ? ' selected' : ''}>纯课件 PDF</option>
                <option value="youtube"${formDraft.mode === 'youtube' ? ' selected' : ''}>YouTube 课程视频</option>
                <option value="tencent_meeting"${formDraft.mode === 'tencent_meeting' ? ' selected' : ''}>腾讯会议云录屏</option>
              </select>
            </label>
            <label class="s1-field-col" style="grid-column: 1 / -1">
              <span>讲次标题</span>
              <input type="text" id="s1-ingest-title" value="${esc(formDraft.title)}">
            </label>
            <details class="s1-more-options" id="s1-ingest-more-options"${formDraft.moreOpen ? ' open' : ''}>
              <summary>更多选项</summary>
              <div class="s1-more-options-body">
                <div class="s1-ingest-options-row">
                  <div class="s1-page-range-field">
                    <span>课件页码</span>
                    <input type="number" id="s1-page-start" min="1" placeholder="起始" value="${esc(formDraft.pageStart)}">
                    <span class="s1-range-sep">–</span>
                    <input type="number" id="s1-page-end" min="1" placeholder="结束" value="${esc(formDraft.pageEnd)}">
                  </div>
                  <label class="s1-check-inline">
                    <input type="checkbox" id="s1-enable-pass-b"${formDraft.enablePassB ? ' checked' : ''}>
                    <span>用关键帧核对课件</span>
                  </label>
                </div>
                <p class="s1-muted s1-passb-hint">构建更慢，但能纠正课件和讲解对不上的地方</p>
              </div>
            </details>
          </div>
        </div>

        ${formDraft.mode === 'tencent_meeting' ? renderTencentMeetingPanel() : formDraft.mode === 'youtube' ? `
        <div class="s1-ingest-assets s1-yt-import-panel">
          <div class="s1-asset-slot">
            <label class="s1-field-col">
              <span>YouTube 视频链接 *</span>
              <input type="url" id="s1-yt-url" placeholder="https://www.youtube.com/watch?v=..." value="${esc(formDraft.youtubeUrl || '')}">
            </label>
            <label class="s1-field-col" style="margin-top:8px">
              <span>备用字幕文本（可选，无公开字幕时粘贴）</span>
              <textarea id="s1-yt-transcript" rows="3" placeholder="留空则自动抓取 YouTube 公开字幕…">${esc(formDraft.youtubeTranscript || '')}</textarea>
            </label>
          </div>
          ${renderAssetSlot('pdf', '配套课件 PDF（可选）', false)}
        </div>
        ` : `
        <div id="s1-quick-import-slot">${renderQuickImportMarkup()}</div>

        <div class="s1-ingest-assets">
          ${renderAssetSlot('pdf', formDraft.mode === 'video_slides' ? '配套课件 PDF（可选）' : '课件 PDF', formDraft.mode !== 'video_slides')}
          ${formDraft.mode === 'video_slides' ? '' : renderAssetSlot('transcript', '逐字稿', true)}
          ${renderAssetSlot('video', '录像', formDraft.mode === 'video_slides')}
        </div>
        `}

        <div class="s1-ingest-section" id="s1-channel-disclosure" role="status" aria-live="polite"></div>

        <div class="s1-ingest-actions">
          <button type="button" class="s1-btn ${inStep4 ? 's1-btn-outline' : 's1-btn-primary'}" id="s1-ingest-start-btn">开始构建</button>
          <span class="${esc(statusCls)}" id="s1-ingest-note" role="status" aria-live="polite">${esc(statusMsg)}</span>
          <button type="button" class="s1-btn s1-btn-sm s1-btn-outline" id="s1-ingest-open-auth" ${showAuthButton ? '' : 'hidden'}>添加授权目录</button>
        </div>

        <div id="s1-ingest-progress-slot">${renderProgressBlock()}</div>
        <div id="s1-draft-preview-slot">${renderDraftPreview()}</div>
      `;

      if (isSlidesOnly) {
        body.querySelector?.('[data-slot="transcript"]')?.setAttribute('style', 'display:none');
        body.querySelector?.('[data-slot="video"]')?.setAttribute('style', 'display:none');
      }
      renderChannelDisclosure();

      bindQuickImportEvents(body.querySelector?.('#s1-quick-import-slot'));
      for (const k of ['pdf', 'transcript', 'video']) {
        bindSlotPickerEvents(body.querySelector?.(`[data-slot-picker="${k}"]`), k);
      }
      bindProgressAndDraftEvents(body.querySelector?.('#s1-ingest-progress-slot'));
      renderedDraftKey = draftKey;
      bindProgressAndDraftEvents(body.querySelector?.('#s1-draft-preview-slot'));

      body.querySelector?.('#s1-open-new-track')?.addEventListener('click', openNewTrackModal);
      body.querySelector?.('#s1-ingest-track')?.addEventListener('change', async e => {
        if (e.target.value === '__create__') {
          e.target.value = trackId;
          openNewTrackModal();
          return;
        }
        captureFormFromDom();
        selectedAssets = { pdf: '', transcript: '', video: '' };
        resetFormDraft();
        clearAllSlotErrors();
        publishedResult = null;
        currentLecId = '';
        currentStatus = null;
        trackedStatuses.clear();
        phaseTimers.clear();
        setDraftFramework('', null);
        renderedDraftKey = '';
        stopTimers();
        if (await loadTrackData(e.target.value) === false) return;
        render();
        void refreshChannels();
        await restoreRelevantLecture();
      });
      body.querySelector?.('#s1-ingest-title')?.addEventListener('input', e => {
        formDraft.title = e.target.value;
      });
      body.querySelector?.('#s1-page-start')?.addEventListener('input', e => {
        formDraft.pageStart = e.target.value;
      });
      body.querySelector?.('#s1-page-end')?.addEventListener('input', e => {
        formDraft.pageEnd = e.target.value;
      });
      body.querySelector?.('#s1-enable-pass-b')?.addEventListener('change', e => {
        formDraft.enablePassB = Boolean(e.target.checked);
        renderChannelDisclosure();
      });
      body.querySelector?.('#s1-ingest-mode')?.addEventListener('change', e => {
        const prevMode = formDraft.mode;
        formDraft.mode = e.target.value;
        if (formDraft.mode === 'tencent_meeting' && !tmState.statusLoaded) {
          void loadTmStatus().then(() => { if (formDraft.mode === 'tencent_meeting') render(); });
        }
        if (prevMode === 'youtube' || formDraft.mode === 'youtube' || prevMode === 'tencent_meeting' || formDraft.mode === 'tencent_meeting' || prevMode === 'video_slides' || formDraft.mode === 'video_slides') {
          render();
          return;
        }
        const slidesOnly = e.target.value === 'slides_only';
        body.querySelector?.('[data-slot="transcript"]')?.setAttribute('style', slidesOnly ? 'display:none' : '');
        body.querySelector?.('[data-slot="video"]')?.setAttribute('style', slidesOnly ? 'display:none' : '');
        renderStepsHeader();
        renderChannelDisclosure();
      });
      body.querySelector?.('#s1-yt-url')?.addEventListener('input', e => {
        formDraft.youtubeUrl = e.target.value;
      });
      body.querySelector?.('#s1-yt-transcript')?.addEventListener('input', e => {
        formDraft.youtubeTranscript = e.target.value;
      });
      body.querySelector?.('#s1-tm-url')?.addEventListener('input', e => {
        tmState.shareUrl = e.target.value;
      });
      body.querySelector?.('#s1-tm-save-dir')?.addEventListener('input', e => {
        tmState.saveDir = e.target.value;
      });
      body.querySelector?.('#s1-tm-direct-url')?.addEventListener('input', e => {
        tmState.directMediaUrl = e.target.value;
      });
      body.querySelector?.('#s1-tm-direct-title')?.addEventListener('input', e => {
        tmState.directTitle = e.target.value;
      });
      body.querySelector?.('#s1-tm-filter')?.addEventListener('input', e => {
        tmState.filter = e.target.value;
        render();
      });
      body.querySelector?.('#s1-tm-rename-tpl')?.addEventListener('input', e => {
        tmState.renameTemplate = e.target.value;
      });
      body.querySelector?.('#s1-tm-transcript-mode')?.addEventListener('change', e => {
        tmState.transcriptMode = e.target.value;
      });
      body.querySelector?.('#s1-tm-apply-tpl')?.addEventListener('click', () => {
        applyTmRenameTemplate();
        render();
      });
      body.querySelectorAll?.('[data-tm-check]').forEach(cb => {
        cb.addEventListener('change', () => {
          const item = tmState.items.find(it => it.id === cb.dataset.tmCheck);
          if (item) item.selected = Boolean(cb.checked);
          render();
        });
      });
      body.querySelectorAll?.('[data-tm-rename]').forEach(inp => {
        inp.addEventListener('input', () => {
          const item = tmState.items.find(it => it.id === inp.dataset.tmRename);
          if (item) item.customName = inp.value;
        });
      });
      body.querySelector?.('#s1-tm-open-btn')?.addEventListener('click', async () => {
        const url = String(body.querySelector?.('#s1-tm-url')?.value ?? tmState.shareUrl).trim();
        tmState.shareUrl = url;
        if (!url) {
          setNote('请先输入腾讯会议云录制分享链接', 's1-status-bad');
          return;
        }
        tmState.opening = true;
        render();
        try {
          const res = await apiJson('/api/workspaces/code/tencent-meeting/open', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ share_url: url }),
          });
          tmState.sessionActive = Boolean(res.session_active);
          setNote(res.message || '已打开登录窗口，请扫码登录后点击「扫描录制列表」', 's1-status-ok');
        } catch (err) {
          setNote('打开登录窗口失败：' + (err.message || err), 's1-status-bad');
        } finally {
          tmState.opening = false;
          render();
        }
      });
      body.querySelector?.('#s1-tm-scan-btn')?.addEventListener('click', async () => {
        const url = String(body.querySelector?.('#s1-tm-url')?.value ?? tmState.shareUrl).trim();
        tmState.shareUrl = url;
        tmState.scanning = true;
        render();
        try {
          const res = await apiJson('/api/workspaces/code/tencent-meeting/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ share_url: url }),
          });
          const raw = Array.isArray(res.items) ? res.items : [];
          tmState.pageTitle = String(res.page_title || '').trim();
          tmState.items = raw.map((it, idx) => ({
            ...it,
            id: String(it.id || `rec-${idx + 1}`),
            selected: true,
            customName: sanitizeTmFilename(it.title || `Lecture ${String(idx + 1).padStart(2, '0')}`),
          }));
          setNote(tmState.items.length ? `已识别 ${tmState.items.length} 条录制，请按名称筛选并重命名` : '未识别到录制条目，请确认已在登录窗口完成登录并打开录制列表页', tmState.items.length ? 's1-status-ok' : 's1-status-bad');
        } catch (err) {
          setNote('扫描录制列表失败：' + (err.message || err), 's1-status-bad');
        } finally {
          tmState.scanning = false;
          render();
        }
      });
      body.querySelector?.('#s1-tm-close-btn')?.addEventListener('click', async () => {
        tmState.closing = true;
        render();
        try {
          await apiJson('/api/workspaces/code/tencent-meeting/close', { method: 'POST' });
          tmState.sessionActive = false;
          setNote('已关闭辅助登录窗口并清理临时会话', 's1-muted');
        } catch (err) {
          setNote('关闭登录窗口失败：' + (err.message || err), 's1-status-bad');
        } finally {
          tmState.closing = false;
          render();
        }
      });
      body.querySelectorAll?.('[data-toggle-path]').forEach(btn => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.togglePath;
          pathOpenByKind[kind] = !pathOpenByKind[kind];
          const row = body.querySelector?.(`[data-path-row="${kind}"]`);
          if (row) row.hidden = !pathOpenByKind[kind];
          if (pathOpenByKind[kind]) {
            body.querySelector?.(`[data-asset-path="${kind}"]`)?.focus?.();
          }
        });
      });
      body.querySelectorAll?.('[data-asset-browse]').forEach(btn => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.assetBrowse;
          if (slotPicker.kind === kind) {
            slotPicker.kind = null;
            renderSlotPicker(kind);
          } else {
            const startDir = lastSlotDirByKind[kind] || null;
            void browseSlotFolder(kind, startDir, { autoEnterSingleRoot: !startDir });
          }
        });
      });
      body.querySelectorAll?.('[data-asset-pick]').forEach(sel => {
        sel.addEventListener('change', () => {
          const kind = sel.dataset.assetPick;
          selectedAssets[kind] = sel.value;
          if (sel.value) setSlotError(kind, '');
          renderStepsHeader();
          renderChannelDisclosure();
        });
      });
      body.querySelectorAll?.('[data-asset-link]').forEach(btn => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.assetLink;
          const inp = body.querySelector?.(`[data-asset-path="${kind}"]`);
          void linkLocalAsset(kind, inp?.value || '');
        });
      });
      body.querySelectorAll?.('[data-asset-file]').forEach(inp => {
        inp.addEventListener('change', async () => {
          const files = [...(inp.files || [])];
          if (!files.length) return;
          const kind = inp.dataset.assetFile;
          if (files.length === 1) {
            void uploadAssetFile(kind, files[0]);
            return;
          }
          for (const file of files) {
            await uploadAssetFile(kind, file);
          }
          if (kind === 'pdf' && formDraft.mode !== 'slides_only') {
            selectedAssets.pdf = 'auto';
            render();
          }
        });
      });
      body.querySelector?.('#s1-ingest-open-auth')?.addEventListener('click', () => {
        global.StudyOneSettings?.open?.({ tab: 'extras', focusCourseRoots: true });
      });
      body.querySelector?.('#s1-ingest-start-btn')?.addEventListener('click', async () => {
        if (submitting) return;
        captureFormFromDom();
        if (channelInfo?.text?.ready !== true) {
          setNote('文本通道尚未就绪，请打开模型设置并刷新通道状态后重试。', 's1-status-bad');
          return;
        }
        if (usesLocalVision() && channelInfo?.vision?.ready !== true) {
          setNote('视觉通道尚未就绪，请关闭画面核对，或配置视觉通道并刷新状态后重试。', 's1-status-bad');
          return;
        }
        const mode = formDraft.mode || 'transcript_slides';
        const title = String(formDraft.title || '').trim();
        if (mode === 'tencent_meeting') {
          if (!trackId) {
            setNote('请先选择或新建课程空间', 's1-status-bad');
            return;
          }
          const saveDir = String(body.querySelector?.('#s1-tm-save-dir')?.value ?? tmState.saveDir ?? '').trim() || 'D:\\CityU';
          tmState.saveDir = saveDir;
          const directMediaUrl = String(body.querySelector?.('#s1-tm-direct-url')?.value ?? tmState.directMediaUrl ?? '').trim();
          const directTitleRaw = String(body.querySelector?.('#s1-tm-direct-title')?.value ?? tmState.directTitle ?? '').trim();
          const chosen = tmState.items.filter(it => it.selected);
          if (!directMediaUrl && !chosen.length) {
            setNote('请先扫描并勾选录制视频，或粘贴播放器 MP4 地址', 's1-status-bad');
            return;
          }
          const reqBody = {
            save_dir: saveDir,
            transcript_mode: tmState.transcriptMode || 'auto_gpu',
            enable_pass_b: Boolean(formDraft.enablePassB),
            pdf_asset_id: selectedAssets.pdf || '',
          };
          if (directMediaUrl) {
            reqBody.direct_media_url = directMediaUrl;
            if (directTitleRaw) {
              const cleanDirect = sanitizeTmFilename(directTitleRaw);
              reqBody.title = cleanDirect.replace(/\.mp4$/i, '');
              reqBody.filename = /\.mp4$/i.test(cleanDirect) ? cleanDirect : `${cleanDirect}.mp4`;
            }
            tmState.directMediaUrl = '';
            const directInp = body.querySelector?.('#s1-tm-direct-url');
            if (directInp) directInp.value = '';
            setNote('正在解析播放器地址并下载 MP4，随后接入知识点构建流水线…', 's1-muted');
          } else {
            const payloadItems = chosen.map((it, idx) => {
              const cleanTitle = sanitizeTmFilename(it.customName || it.title || `Lecture ${String(idx + 1).padStart(2, '0')}`);
              const filename = /\.mp4$/i.test(cleanTitle) ? cleanTitle : `${cleanTitle}.mp4`;
              return {
                id: it.id,
                title: cleanTitle.replace(/\.mp4$/i, ''),
                filename,
                share_url: it.share_url || tmState.shareUrl,
                video_url: it.video_url || '',
              };
            });
            reqBody.items = payloadItems;
            setNote(`正在下载 ${payloadItems.length} 条腾讯会议录制并接入处理流水线…`, 's1-muted');
          }
          const source = sourceContext();
          submitting = true;
          const startButton = body.querySelector?.('#s1-ingest-start-btn');
          if (startButton) startButton.disabled = true;
          try {
            const res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(trackId)}/tencent-meeting/import`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(reqBody),
            });
            if (!isCurrentSource(source)) return;
            const results = Array.isArray(res.results) ? res.results : [];
            const okItems = results.filter(r => r.lec_id && !r.error);
            const failItems = results.filter(r => r.error);
            await loadTrackData(source.trackId);
            if (!isCurrentSource(source)) return;
            if (okItems.length) {
              await restoreRelevantLecture(okItems[0].lec_id);
              if (!isCurrentSource(source)) return;
              const warnItems = okItems.filter(r => r.warning);
              const warnSuffix = warnItems.length ? `（提示：${warnItems[0].warning}）` : '';
              setNote(
                failItems.length
                  ? `已接入 ${okItems.length} 条，${failItems.length} 条失败（${failItems[0].error}）${warnSuffix}`
                  : `已下载并接入 ${okItems.length} 条录制到视频处理流水线${warnSuffix}`,
                failItems.length ? 's1-status-bad' : 's1-status-ok',
              );
            } else {
              setNote('未能接入任何录制：' + (failItems[0]?.error || '请检查登录态与存储目录授权'), 's1-status-bad');
            }
            return;
          } catch (err) {
            if (!isCurrentSource(source)) return;
            setNote('腾讯会议抓取失败：' + (err.message || err), 's1-status-bad');
            return;
          } finally {
            if (isCurrentSource(source)) {
              submitting = false;
              if (startButton) startButton.disabled = false;
            }
          }
        }
        if (mode === 'youtube') {
          const ytUrl = String(body.querySelector?.('#s1-yt-url')?.value ?? formDraft.youtubeUrl ?? '').trim();
          const ytTranscript = String(body.querySelector?.('#s1-yt-transcript')?.value ?? formDraft.youtubeTranscript ?? '').trim();
          if (!trackId) {
            setNote('请先选择或新建课程空间', 's1-status-bad');
            return;
          }
          if (!ytUrl) {
            setNote('请先输入 YouTube 视频链接', 's1-status-bad');
            return;
          }
          const ytPageRange = validatePageRange(formDraft.pageStart, formDraft.pageEnd);
          if (!ytPageRange.ok) {
            setNote(ytPageRange.error, 's1-status-bad');
            return;
          }
          setNote('正在抓取 YouTube 公开字幕并提交构建…', 's1-muted');
          const source = sourceContext();
          submitting = true;
          const startButton = body.querySelector?.('#s1-ingest-start-btn');
          if (startButton) startButton.disabled = true;
          try {
            let res;
            try {
              res = await apiJson(`/api/workspaces/code/tracks/${encodeURIComponent(trackId)}/youtube/import`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  url: ytUrl,
                  title,
                  transcript_text: ytTranscript,
                  pdf_asset_id: selectedAssets.pdf || undefined,
                  page_range: ytPageRange.range,
                  auto_ingest: true,
                  enable_pass_b: false,
                }),
              });
            } catch (err) {
              if (!isCurrentSource(source)) return;
              if (err.status === 409 && err.code === 'ingest_active') {
                await loadTrackData(source.trackId);
                if (!isCurrentSource(source)) return;
                await restoreRelevantLecture(err.data?.lec_id || err.data?.lecture?.lec_id || '');
                if (!isCurrentSource(source)) return;
                setNote('该 YouTube 讲次正在后台运行，已为你恢复实时进度', 's1-muted');
                return;
              }
              setNote('YouTube 导入受理失败：' + (err.message || err), 's1-status-bad');
              return;
            }
            if (!isCurrentSource(source)) return;
            publishedResult = null;
            pollErrorCount = 0;
            // Register the accepted receipt before optional list refreshes can fail.
            try {
              await acceptIngestResult(res, source);
            } catch {
              if (!isCurrentSource(source)) return;
              schedulePoll(1000);
              setNote('YouTube 导入已受理，暂时无法读取进度，请稍后重开窗口查看。', 's1-muted');
              return;
            }
            if (isCurrentSource(source) && ['queued', 'running'].includes(res.status)) {
              setNote('YouTube 导入已受理，正在构建知识框架…', 's1-status-ok');
            }
            return;
          } finally {
            if (isCurrentSource(source)) {
              submitting = false;
              if (startButton) startButton.disabled = false;
            }
          }
        }
        const rawStart = String(formDraft.pageStart ?? '').trim();
        const rawEnd = String(formDraft.pageEnd ?? '').trim();
        const enablePassB = Boolean(formDraft.enablePassB);
        if (!title) return setNote('请填写讲次标题', 's1-status-bad');
        const pageRange = validatePageRange(rawStart, rawEnd);
        if (!pageRange.ok) return setNote(pageRange.error, 's1-status-bad');
        const noAssetsPicked = !selectedAssets.pdf && !selectedAssets.transcript && !selectedAssets.video;
        if (noAssetsPicked) {
          const lookup = findUniqueResumableByTitle(title);
          if (lookup.ambiguous) {
            return setNote('存在多个同名未完成讲次，请在「已导入讲次与资产」中选择续跑', 's1-status-bad');
          }
          if (lookup.match) {
            try {
              if (['cancelled', 'failed', 'interrupted'].includes(lookup.match.status)) {
                await retryIngest(lookup.match.lec_id);
              } else {
                currentLecId = lookup.match.lec_id;
                const st = await pollOnce();
                if (st && ['queued', 'running', 'cancelling'].includes(st.status)) schedulePoll(1000);
              }
              return;
            } catch (err) {
              setNote('续跑失败：' + (err.message || err), 's1-status-bad');
              return;
            }
          }
        }
        if (mode === 'video_slides') {
          if (!selectedAssets.video) {
            const msg = '本地录像自动转录模式必须先选择本地录像文件';
            setSlotError('video', msg);
            return setNote(msg, 's1-status-bad');
          }
        } else if (!selectedAssets.pdf) {
          const msg = '尚未选择课件 PDF。请点击「选择文件」或「从电脑上传」后再构建';
          setSlotError('pdf', msg);
          return setNote(msg, 's1-status-bad');
        }
        if (mode === 'transcript_slides' && !selectedAssets.transcript) {
          const msg = '尚未选择逐字稿。请选择逐字稿文件，或将导入模式切换为「纯课件 PDF」';
          setSlotError('transcript', msg);
          return setNote(msg, 's1-status-bad');
        }
        const payload = {
          mode,
          title,
          ...(selectedAssets.pdf ? { pdf_asset_id: selectedAssets.pdf } : {}),
          ...(mode === 'video_slides' ? { video_asset_id: selectedAssets.video } : {}),
          enable_pass_b: enablePassB,
        };
        if (mode === 'transcript_slides') {
          payload.transcript_asset_id = selectedAssets.transcript;
          if (selectedAssets.video) payload.video_asset_id = selectedAssets.video;
        }
        if (pageRange.range) payload.page_range = pageRange.range;
        try {
          await startIngest(payload);
        } catch (err) {
          setNote('提交失败：' + (err.message || err), 's1-status-bad');
        }
      });
    }

    async function open(options = {}) {
      const root = ensureModal();
      if (!root) return;
      resetReceiptView();
      channelInfo = null;
      channelError = '';
      activeTab = options.tab || 'ingest';
      statusMsg = '';
      showAuthButton = false;
      newTrackOpen = false;
      publishedResult = null;
      pathOpenByKind = { pdf: false, transcript: false, video: false };
      slotErrors = { pdf: '', transcript: '', video: '' };
      closeNewTrackModal();
      quickBox.open = true;
      quickBox.error = '';
      slotPicker.kind = null;
      slotPicker.data = null;
      slotPicker.error = '';
      const list = Array.isArray(options.tracks) ? [...options.tracks] : [...tracks];
      if (options.trackId && options.trackId !== 'studyone-code' && !list.some(t => t.track_id === options.trackId)) {
        list.push({ track_id: options.trackId, title: options.trackId });
      }
      tracks = list;
      const courseTracks = list.filter(t => !t.builtin && t.track_id !== 'studyone-code');
      const initial = (options.trackId && options.trackId !== 'studyone-code')
        ? options.trackId
        : (courseTracks[0]?.track_id || '');
      let source;
      if (initial) {
        const loading = loadTrackData(initial);
        source = sourceContext();
        try { await loading; } catch { /* ignore */ }
      } else {
        trackId = '';
        assets = [];
        lectures = [];
        source = sourceContext();
      }
      if (!isCurrentSource(source)) return;
      root.hidden = false;
      notifyQueueState();
      render();
      void refreshChannels();
      if (trackId && options.autoLoadQuick !== false) {
        void browseQuickImport(null);
      }
      if (lectures.length) {
        await restoreRelevantLecture(options.lectureId || '');
      } else if (options.lectureId && isCurrentSource(source)) {
        setNote('该课程空间中找不到指定讲次，请在已导入讲次中重新选择。', 's1-status-bad');
      } else if (hasAnyActiveJob()) {
        schedulePoll(500);
      }
    }

    function close() {
      viewEpoch += 1;
      submitting = false;
      stopTimers();
      closeNewTrackModal();
      if (modalEl) modalEl.hidden = true;
      notifyQueueState();
      if (hasAnyActiveJob()) schedulePoll(1000);
    }

    return {
      open,
      close,
      openNewTrackModal,
      closeNewTrackModal,
      findUniqueResumableByTitle,
      createTrack,
      browseAuthorized,
      browseQuickImport,
      browseSlotFolder,
      batchLinkQuickLecture,
      linkLocalAsset,
      uploadAssetFile,
      startIngest,
      pollOnce,
      cancelIngest,
      retryIngest,
      publishFramework,
      validatePageRange,
      resetFormDraft,
      getState: () => ({ trackId, currentLecId, currentStatus, trackedCount: trackedStatuses.size, draftFramework, publishStageId, quickBox, slotPicker, selectedAssets, formDraft, newTrackOpen }),
    };
  }

  global.StudyOneCourseIngest = {
    slugifyTrackId,
    buildUploadHeaders,
    summarizePipeline,
    formatDuration,
    createModalController,
  };
})(globalThis);
