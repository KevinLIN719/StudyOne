/* StudyOne Layout B Multimodal Course Stage (Video + Slides + Summary + Staged Exercises + Transcript) */
(function (global) {
  'use strict';

  function esc(text) {
    return global.StudyOneShell
      ? global.StudyOneShell.escapeHtml(text)
      : String(text ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[ch]));
  }

  function renderInlineMd(raw) {
    const codeTokens = [];
    let s = esc(String(raw ?? '')).replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${code}</code>`);
      return `\u0000IC${idx}\u0000`;
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    s = s.replace(/\u0000IC(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
    return s;
  }

  function renderRichMd(raw) {
    const src = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
    if (!src) return '';
    const blocks = [];
    const fenced = src.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = blocks.length;
      const cls = lang ? ` class="lang-${esc(lang)}"` : '';
      blocks.push(`<pre class="s1-ex-code"><code${cls}>${esc(code.replace(/\n$/, ''))}</code></pre>`);
      return `\n\u0000CB${idx}\u0000\n`;
    });
    const out = [];
    let listItems = [];
    const flushList = () => {
      if (!listItems.length) return;
      out.push(`<ul>${listItems.join('')}</ul>`);
      listItems = [];
    };
    for (const rawLine of fenced.split('\n')) {
      const line = rawLine.trim();
      const cb = line.match(/^\u0000CB(\d+)\u0000$/);
      if (cb) {
        flushList();
        out.push(blocks[Number(cb[1])] || '');
        continue;
      }
      if (!line) {
        flushList();
        continue;
      }
      const li = line.match(/^[-*]\s+(.+)$/);
      if (li) {
        listItems.push(`<li>${renderInlineMd(li[1])}</li>`);
        continue;
      }
      flushList();
      out.push(`<p>${renderInlineMd(line)}</p>`);
    }
    flushList();
    return out.join('');
  }

  function extractSourceFiles(text) {
    const found = [];
    const seen = new Set();
    const re = /\b([A-Za-z_][A-Za-z0-9_.-]{0,60}\.(?:java|py|c|cpp|h|hpp|js|ts|cs|go|rs|sql))\b/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const name = m[1];
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(name);
      if (found.length >= 6) break;
    }
    return found;
  }

  function formatClock(sec) {
    return global.StudyOnePlayer?.formatClock
      ? global.StudyOnePlayer.formatClock(sec)
      : (() => {
        const t = Math.max(0, Math.floor(Number(sec || 0)));
        const h = Math.floor(t / 3600);
        const m = Math.floor((t % 3600) / 60);
        const s = t % 60;
        const p = n => String(n).padStart(2, '0');
        return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
      })();
  }

  const SOURCE_LABELS = {
    slide_text: '课件原文',
    teacher_oral: '教师口述',
    exam_notice: '考核提示',
  };

  const EXERCISE_KIND_LABELS = {
    choice: '选择题',
    fill: '填空题',
    trace: '追踪题',
    code: '代码题',
    counterexample: '反例题',
  };

  const PAIRING_LABELS = {
    matched: '课件与录像已核对匹配',
    duration_mismatch: '录像时长与逐字稿不一致（已禁用误跳区间）',
    pdf_name_mismatch: '逐字稿 PDF 名称与绑定课件不一致',
    unverified: '配对信息待核对',
  };

  const PAGE_CONF_LABELS = {
    manual: '人工指定',
    inferred: '推测',
    none: '未匹配',
    verified: '已核实',
  };

  function sourceLabel(src) {
    return SOURCE_LABELS[src] || src || '参考材料';
  }

  function exerciseKindLabel(kind) {
    return EXERCISE_KIND_LABELS[kind] || kind || '练习题';
  }

  function filterNodeUnits(framework, nodeEvidenceIds) {
    const units = Array.isArray(framework?.knowledge_units) ? framework.knowledge_units : [];
    const allow = new Set(Array.isArray(nodeEvidenceIds) ? nodeEvidenceIds : []);
    if (!allow.size) return units.filter(u => u.source !== 'exam_notice');
    const matched = units.filter(u =>
      Array.isArray(u.evidence_ids) && u.evidence_ids.some(id => allow.has(id))
    );
    return matched.length ? matched : units.filter(u => u.source !== 'exam_notice');
  }

  function filterNodeVerifyPoints(framework, nodeEvidenceIds) {
    const list = Array.isArray(framework?.verify_points) ? framework.verify_points : [];
    const allow = new Set(Array.isArray(nodeEvidenceIds) ? nodeEvidenceIds : []);
    if (!allow.size) return list;
    const matched = list.filter(v =>
      Array.isArray(v.evidence_ids) && v.evidence_ids.some(id => allow.has(id))
    );
    return matched;
  }

  function filterStepEvidence(framework, stepEvidenceIds) {
    const map = framework?.evidence && typeof framework.evidence === 'object' ? framework.evidence : {};
    const ids = Array.isArray(stepEvidenceIds) ? stepEvidenceIds : [];
    const slides = [];
    const transcripts = [];
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const item = map[id];
      if (!item) continue;
      if (item.kind === 'slide') slides.push(item);
      else if (item.kind === 'transcript') transcripts.push(item);
    }
    slides.sort((a, b) => Number(a.page || 0) - Number(b.page || 0));
    transcripts.sort((a, b) => Number(a.start_s || 0) - Number(b.start_s || 0));
    return { slides, transcripts };
  }

  function createStageController(doc, callbacks = {}) {
    let host = null;
    let player = null;
    let currentAssetKey = '';
    let viewMode = 'split'; // 'split' | 'video' | 'slides'
    let bottomTab = 'summary'; // 'summary' | 'exercises' | 'transcript'
    let autoPause = true;
    let activePdfId = '';
    let slidePage = 1;
    let slideZoom = false;
    let slideTextFallback = false;
    let highlightSegmentId = '';
    let latestCtx = null;

    function getSlidesTarget(ctx) {
      if (ctx?.slidesHost) return ctx.slidesHost;
      return host?.querySelector?.('[data-slides-col]') || null;
    }

    function destroy() {
      if (player) {
        player.destroy();
        player = null;
      }
      currentAssetKey = '';
      if (latestCtx?.slidesHost) {
        latestCtx.slidesHost.innerHTML = '';
        latestCtx.slidesHost.hidden = true;
      }
      if (host) {
        host.innerHTML = '';
        host.hidden = true;
      }
      latestCtx = null;
    }

    function hasPlayableVideo(ctx) {
      return Boolean(ctx?.trackId && ctx?.course?.video_asset_id);
    }

    function videoSpansValid(ctx) {
      return hasPlayableVideo(ctx) && ctx?.course?.pairing_status === 'matched' && Array.isArray(ctx?.course?.video_span);
    }

    function assetStreamUrl(trackId, assetId) {
      return `/api/workspaces/code/tracks/${encodeURIComponent(trackId)}/assets/${encodeURIComponent(assetId)}/stream`;
    }

    function slidePageUrl(trackId, assetId, page, format = 'png') {
      return `/api/workspaces/code/tracks/${encodeURIComponent(trackId)}/assets/${encodeURIComponent(assetId)}/page/${encodeURIComponent(page)}?format=${format}&dpi=150`;
    }

    function buildChapters(ctx) {
      const steps = Array.isArray(ctx?.session?.steps) ? ctx.session.steps : (ctx?.course?.steps || []);
      const doneSet = new Set(ctx?.session?.completed_steps || []);
      const out = [];
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        if (Array.isArray(s.video_span) && s.video_span.length === 2) {
          out.push({
            id: s.id,
            index: i,
            rawTitle: s.title,
            title: `${i + 1}. ${s.title}`,
            start_s: Number(s.video_span[0]),
            end_s: Number(s.video_span[1]),
            done: doneSet.has(s.id),
          });
        }
      }
      return out;
    }

    function earliestEvidenceTime(framework, evidenceIds) {
      const evMap = framework?.evidence || {};
      let minT = null;
      for (const id of evidenceIds || []) {
        const item = evMap[id];
        if (item && item.kind === 'transcript' && Number.isFinite(Number(item.start_s))) {
          const val = Number(item.start_s);
          if (minT === null || val < minT) minT = val;
        }
      }
      return minT;
    }

    function collectPdfIds(ctx, stepSlides = []) {
      const ids = [];
      const add = id => {
        const s = String(id || '').trim();
        if (s && !ids.includes(s)) ids.push(s);
      };
      for (const s of stepSlides) add(s?.asset_id);
      for (const id of (ctx?.course?.pdf_asset_ids || [])) add(id);
      for (const id of (ctx?.framework?.pdf_asset_ids || [])) add(id);
      add(ctx?.course?.pdf_asset_id);
      add(ctx?.framework?.pdf_asset_id);
      for (const ev of Object.values(ctx?.framework?.evidence || {})) {
        if (ev?.kind === 'slide') add(ev.asset_id);
      }
      return ids;
    }

    function resolvePdfMeta(ctx, pdfId) {
      const assets = Array.isArray(ctx?.pdfAssets) ? ctx.pdfAssets : [];
      const found = assets.find(a => a && a.asset_id === pdfId) || null;
      const rawCount = Number(found?.page_count || 0);
      const totalPages = Number.isInteger(rawCount) && rawCount > 0 ? rawCount : 0;
      const name = String(found?.display_name || found?.source_name || '').trim();
      return { id: pdfId, name, totalPages };
    }

    function renderSlidesBody(slidesBox, ctx, stepSlides) {
      if (!slidesBox) return;
      const pdfIds = collectPdfIds(ctx, stepSlides);
      if (!pdfIds.length) {
        slidesBox.innerHTML = '<div class="s1-stage-empty">本视频无对应课件</div>';
        return;
      }
      if (!activePdfId || !pdfIds.includes(activePdfId)) {
        activePdfId = pdfIds[0];
      }
      const pdfId = activePdfId;
      const pdfMeta = resolvePdfMeta(ctx, pdfId);
      const totalPages = pdfMeta.totalPages;
      if (slidePage < 1) slidePage = 1;
      if (totalPages > 0 && slidePage > totalPages) slidePage = totalPages;

      const urlPng = slidePageUrl(ctx.trackId, pdfId, slidePage, 'png');
      const multiPdf = pdfIds.length > 1;
      const pdfSelector = multiPdf
        ? `<select class="s1-slide-pdf-select" data-slide-pdf-select aria-label="切换课件 PDF" style="max-width:190px;font-size:12px">${pdfIds.map(id => {
          const m = resolvePdfMeta(ctx, id);
          return `<option value="${esc(id)}"${id === pdfId ? ' selected' : ''}>${esc(m.name || id)}</option>`;
        }).join('')}</select>`
        : (pdfMeta.name ? `<span class="s1-muted" style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px" title="${esc(pdfMeta.name)}">${esc(pdfMeta.name)}</span>` : '');
      const pills = stepSlides.map(s => {
        const sPdf = s.asset_id || pdfId;
        const isAct = Number(s.page) === slidePage && sPdf === pdfId;
        return `<button type="button" class="s1-slide-pill${isAct ? ' is-active' : ''}" data-slide-goto="${esc(s.page)}" data-slide-pdf="${esc(sPdf)}">第 ${esc(s.page)} 页</button>`;
      }).join('');
      const atEnd = totalPages > 0 && slidePage >= totalPages;
      slidesBox.innerHTML = `
        <div class="s1-slide-toolbar">
          <div class="s1-slide-pills">${pdfSelector}${pills}</div>
          <div class="s1-slide-actions">
            <button type="button" class="s1-btn s1-btn-sm" data-slide-zoom aria-label="${slideZoom ? '还原课件缩放' : '放大课件'}">${slideZoom ? '还原' : '放大'}</button>
            <button type="button" class="s1-btn s1-btn-sm" data-slide-text aria-label="${slideTextFallback ? '查看课件原图' : '查看课件纯文本'}">${slideTextFallback ? '原图' : '纯文本'}</button>
          </div>
        </div>
        <div class="s1-slide-viewport${slideZoom ? ' is-zoomed' : ''}">
          ${slideTextFallback
            ? '<pre class="s1-slide-text-pane" data-slide-text-pane>正在读取本页文本…</pre>'
            : `<img class="s1-slide-img" src="${esc(urlPng)}" alt="课件第 ${esc(slidePage)} 页">`}
        </div>
        <div class="s1-slide-foot">
          <div class="s1-slide-nav">
            <button type="button" class="s1-btn s1-btn-sm" data-slide-prev aria-label="上一页" ${slidePage <= 1 ? 'disabled' : ''}>‹</button>
            <span class="s1-slide-cur">${esc(slidePage)}${totalPages > 0 ? ` / ${esc(totalPages)}` : ''}</span>
            <button type="button" class="s1-btn s1-btn-sm" data-slide-next aria-label="下一页" ${atEnd ? 'disabled' : ''}>›</button>
          </div>
        </div>
      `;

      slidesBox.querySelector?.('[data-slide-pdf-select]')?.addEventListener('change', e => {
        const nextId = String(e.target.value || '').trim();
        if (nextId && nextId !== activePdfId) {
          activePdfId = nextId;
          slidePage = 1;
          slideTextFallback = false;
          renderSlidesBody(slidesBox, ctx, stepSlides);
        }
      });
      slidesBox.querySelector?.('[data-slide-prev]')?.addEventListener('click', () => {
        if (slidePage > 1) {
          slidePage -= 1;
          slideTextFallback = false;
          renderSlidesBody(slidesBox, ctx, stepSlides);
        }
      });
      slidesBox.querySelector?.('[data-slide-next]')?.addEventListener('click', () => {
        if (totalPages > 0 && slidePage >= totalPages) return;
        slidePage += 1;
        slideTextFallback = false;
        renderSlidesBody(slidesBox, ctx, stepSlides);
      });
      slidesBox.querySelectorAll?.('[data-slide-goto]').forEach(btn => {
        btn.addEventListener('click', () => {
          const targetPdf = String(btn.dataset.slidePdf || '').trim();
          if (targetPdf) activePdfId = targetPdf;
          slidePage = Number(btn.dataset.slideGoto) || 1;
          slideTextFallback = false;
          renderSlidesBody(slidesBox, ctx, stepSlides);
        });
      });
      slidesBox.querySelector?.('[data-slide-zoom]')?.addEventListener('click', () => {
        slideZoom = !slideZoom;
        renderSlidesBody(slidesBox, ctx, stepSlides);
      });
      slidesBox.querySelector?.('[data-slide-text]')?.addEventListener('click', () => {
        slideTextFallback = !slideTextFallback;
        renderSlidesBody(slidesBox, ctx, stepSlides);
      });

      const img = slidesBox.querySelector?.('.s1-slide-img');
      img?.addEventListener('error', () => {
        slideTextFallback = true;
        renderSlidesBody(slidesBox, ctx, stepSlides);
      });

      if (slideTextFallback && typeof global.fetch === 'function') {
        const txtPane = slidesBox.querySelector?.('[data-slide-text-pane]');
        global.fetch(slidePageUrl(ctx.trackId, pdfId, slidePage, 'text'))
          .then(res => res.ok ? res.text() : Promise.reject(new Error(`第 ${slidePage} 页不存在`)))
          .then(text => { if (txtPane) txtPane.textContent = text || '（本页无可提取文字）'; })
          .catch(err => { if (txtPane) txtPane.textContent = '无法读取课件页：' + (err.message || err); });
      }
    }

    function renderBottomPane(bottomBody, ctx, stepEvidence) {
      if (!bottomBody) return;
      const framework = ctx.framework || {};
      const session = ctx.session || {};
      const steps = Array.isArray(session.steps) ? session.steps : [];
      const curIdx = Math.min(Math.max(0, Number(session.current_step_index || 0)), Math.max(0, steps.length - 1));
      const curStep = steps[curIdx] || null;
      const nodeEvIds = [
        ...(curStep?.evidence_ids || []),
        ...steps.flatMap(s => s.evidence_ids || []),
      ];

      if (bottomTab === 'summary') {
        // Show only the most relevant units for the CURRENT step (max 3), hiding raw lecture dumps & [VERIFY] audit walls
        const curStepEvIds = Array.isArray(curStep?.evidence_ids) ? curStep.evidence_ids : [];
        const allUnits = Array.isArray(framework?.knowledge_units) ? framework.knowledge_units : [];
        let stepUnits = [];
        if (curStepEvIds.length) {
          const stepAllow = new Set(curStepEvIds);
          stepUnits = allUnits.filter(u =>
            u.source !== 'exam_notice'
            && Array.isArray(u.evidence_ids)
            && u.evidence_ids.some(id => stepAllow.has(id))
          );
        }
        if (!stepUnits.length) {
          stepUnits = filterNodeUnits(framework, nodeEvIds).filter(u => u.source !== 'exam_notice').slice(0, 2);
        } else {
          stepUnits = stepUnits.slice(0, 3);
        }

        const stepExam = curStepEvIds.length
          ? (Array.isArray(framework.exam_notice) ? framework.exam_notice : []).filter(ex =>
            Array.isArray(ex.evidence_ids) && ex.evidence_ids.some(id => curStepEvIds.includes(id))
          ).slice(0, 1)
          : [];

        const unitHtml = stepUnits.length
          ? stepUnits.map(u => {
            const t0 = earliestEvidenceTime(framework, u.evidence_ids);
            const jumpBtn = (t0 !== null && hasPlayableVideo(ctx))
              ? `<button type="button" class="s1-btn s1-btn-sm s1-inline-jump" data-jump-sec="${t0}">${formatClock(t0)}</button>`
              : '';
            return `<article class="s1-unit-card">
              <div class="s1-unit-head">
                <strong>${esc(u.title)}</strong>
                ${jumpBtn}
                <span class="s1-unit-source">${esc(sourceLabel(u.source))}</span>
              </div>
              <div class="s1-unit-text s1-ex-md">${renderRichMd(u.text)}</div>
            </article>`;
          }).join('')
          : '<p class="s1-muted">当前步骤暂无对应精讲要点，可直接查看右侧课件或逐字稿。</p>';

        const examHtml = stepExam.length
          ? `<div class="s1-exam-box">
              <strong>考核提示：</strong>${esc(stepExam[0].title)} — ${esc(stepExam[0].text)}
            </div>`
          : '';

        bottomBody.innerHTML = `${examHtml}${unitHtml}`;
        bottomBody.querySelectorAll?.('[data-jump-sec]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (viewMode === 'slides') {
              viewMode = 'split';
              syncViewMode();
            }
            player?.seek(Number(btn.dataset.jumpSec));
            player?.play();
          });
        });
        return;
      }

      if (bottomTab === 'exercises') {
        // STRICT SECURITY BOUNDARY: exercises come ONLY from public session.exercises, NEVER framework.json!
        const allExercises = Array.isArray(session.exercises) ? session.exercises : [];
        const stepId = curStep?.id || '';
        const ordered = [
          ...allExercises.filter(ex => ex.step_id === stepId),
          ...allExercises.filter(ex => ex.step_id !== stepId),
        ];
        if (!ordered.length) {
          bottomBody.innerHTML = '<p class="s1-muted">当前知识点暂无预设练习题，可直接在右侧向 Tutor 提问。</p>';
          return;
        }
        const stepById = new Map((Array.isArray(session.steps) ? session.steps : []).map(s => [s.id, s]));
        bottomBody.innerHTML = ordered.map(ex => {
          const isCurStep = ex.step_id === stepId;
          const isPicked = ctx.activeExerciseId === ex.exercise_id;
          const exStep = stepById.get(ex.step_id);
          const exEv = filterStepEvidence(framework, exStep?.evidence_ids || []);
          const slidePages = Array.from(new Set([
            ...exEv.slides.map(s => Number(s.page)).filter(p => Number.isFinite(p) && p > 0),
            ...exEv.transcripts.map(t => Number(t.page_hint)).filter(p => Number.isFinite(p) && p > 0),
          ])).sort((a, b) => a - b);
          const firstOral = exEv.transcripts[0] || null;
          const provenanceParts = [];
          if (slidePages.length) {
            const label = slidePages.length === 1
              ? `课件第 ${slidePages[0]} 页`
              : `课件第 ${slidePages[0]}–${slidePages[slidePages.length - 1]} 页`;
            provenanceParts.push(`<button type="button" class="s1-ex-prov-link" data-ex-jump-page="${slidePages[0]}">${label}</button>`);
          }
          if (firstOral && hasPlayableVideo(ctx)) {
            provenanceParts.push(`<button type="button" class="s1-ex-prov-link" data-ex-jump-sec="${firstOral.start_s}">课堂讲解 ${formatClock(firstOral.start_s)}</button>`);
          }
          const provenanceHtml = provenanceParts.length
            ? `<div class="s1-ex-prov">来源：${provenanceParts.join('<span class="s1-muted"> · </span>')}</div>`
            : '';
          const opts = Array.isArray(ex.options) && ex.options.length
            ? `<div class="s1-ex-opts">${ex.options.map(opt =>
              `<button type="button" class="s1-btn s1-btn-sm" data-ex-pick="${esc(ex.exercise_id)}" data-ex-opt="${esc(opt)}" ${isCurStep ? '' : 'disabled'}>${renderInlineMd(opt)}</button>`
            ).join('')}</div>`
            : '';
          const srcFiles = extractSourceFiles(ex.prompt);
          const srcBtns = srcFiles.length
            ? `<div class="s1-ex-source-row">${srcFiles.map(fn =>
              `<button type="button" class="s1-btn s1-btn-sm s1-btn-outline" data-open-course-source="${esc(fn)}">查看源码：${esc(fn)}</button>`
            ).join('')}</div>`
            : '';
          const revealed = ex.answer_revealed === true;
          const answerHtml = revealed
            ? `<div class="s1-ex-solution">
                <div class="s1-ex-md"><strong>参考答案：</strong>${renderRichMd(ex.reference_answer || '')}</div>
                ${ex.explanation ? `<div class="s1-ex-md"><strong>解析：</strong>${renderRichMd(ex.explanation)}</div>` : ''}
              </div>`
            : '<p class="s1-muted s1-ex-locked">参考答案已隐藏：提交本题作答后解锁，或点击「查看参考解析（记为帮助）」。</p>';
          return `<article class="s1-ex-card${isPicked ? ' is-selected' : ''}${isCurStep ? ' is-current-step' : ''}">
            <div class="s1-ex-head">
              <span class="s1-src-badge is-ex">${esc(exerciseKindLabel(ex.kind))}</span>
              <span class="s1-muted">${isCurStep ? '当前微步骤练习' : '其他微步骤'}</span>
              ${revealed ? '<span class="s1-ex-unlocked">已解锁解析</span>' : ''}
            </div>
            ${provenanceHtml}
            <div class="s1-ex-prompt s1-ex-md">${renderRichMd(ex.prompt)}</div>
            ${srcBtns}
            ${opts}
            <div class="s1-ex-actions">
              <button type="button" class="s1-btn s1-btn-sm ${isPicked ? 'is-active' : 's1-btn-outline'}" data-ex-select="${esc(ex.exercise_id)}" ${isCurStep ? '' : 'disabled'}>${isPicked ? '已选中（右侧作答）' : '选中提交给 Tutor'}</button>
              ${(!revealed && isCurStep)
                ? `<button type="button" class="s1-btn s1-btn-sm" data-ex-reveal="${esc(ex.exercise_id)}">查看参考解析（记为帮助）</button>`
                : ''}
            </div>
            ${answerHtml}
          </article>`;
        }).join('');

        bottomBody.querySelectorAll?.('[data-ex-jump-page]').forEach(btn => {
          btn.addEventListener('click', () => {
            const p = Number(btn.dataset.exJumpPage);
            if (p > 0) {
              callbacks.onJumpSlidePage?.(p);
              jumpToEvidence({ kind: 'slide', page: p });
            }
          });
        });
        bottomBody.querySelectorAll?.('[data-ex-jump-sec]').forEach(btn => {
          btn.addEventListener('click', () => {
            playAt(Number(btn.dataset.exJumpSec));
          });
        });

        bottomBody.querySelectorAll?.('[data-open-course-source]').forEach(btn => {
          btn.addEventListener('click', () => {
            callbacks.onOpenCourseSource?.(btn.dataset.openCourseSource);
          });
        });

        bottomBody.querySelectorAll?.('[data-ex-select]').forEach(btn => {
          btn.addEventListener('click', () => {
            const ex = ordered.find(e => e.exercise_id === btn.dataset.exSelect);
            if (ex) callbacks.onSelectExercise?.(ex);
          });
        });
        bottomBody.querySelectorAll?.('[data-ex-pick]').forEach(btn => {
          btn.addEventListener('click', () => {
            const ex = ordered.find(e => e.exercise_id === btn.dataset.exPick);
            if (ex) callbacks.onSelectExercise?.(ex, btn.dataset.exOpt);
          });
        });
        bottomBody.querySelectorAll?.('[data-ex-reveal]').forEach(btn => {
          btn.addEventListener('click', () => callbacks.onRevealAnswer?.(btn.dataset.exReveal));
        });
        return;
      }

      // transcript tab
      const segs = stepEvidence.transcripts.length
        ? stepEvidence.transcripts
        : filterStepEvidence(framework, nodeEvIds).transcripts;
      if (!segs.length) {
        bottomBody.innerHTML = '<p class="s1-muted">当前微步骤无逐字稿证据（纯课件模式或未对齐时段）。</p>';
        return;
      }
      bottomBody.innerHTML = segs.map(seg => {
        const active = highlightSegmentId && seg.segment_id === highlightSegmentId;
        const pageTag = seg.page_hint
          ? `${PAGE_CONF_LABELS[seg.confidence] || seg.confidence}第 ${seg.page_hint} 页`
          : (PAGE_CONF_LABELS[seg.confidence] || '未匹配');
        return `<div class="s1-seg-row${active ? ' is-highlight' : ''}" data-seg-id="${esc(seg.segment_id)}">
          <button type="button" class="s1-seg-time" data-seek-seg="${esc(seg.start_s)}">${formatClock(seg.start_s)}</button>
          <span class="s1-seg-text">${esc(seg.text)}</span>
          <small class="s1-seg-conf">${esc(pageTag)}</small>
        </div>`;
      }).join('');
      bottomBody.querySelectorAll?.('[data-seek-seg]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (hasPlayableVideo(ctx)) {
            if (viewMode === 'slides') {
              viewMode = 'split';
              syncViewMode();
            }
            player?.seek(Number(btn.dataset.seekSeg));
            player?.play();
          }
        });
      });
    }

    function syncViewMode() {
      if (!host) return;
      const top = host.querySelector?.('.s1-stage-top');
      const externalSlides = Boolean(latestCtx?.slidesHost);
      if (top) top.dataset.viewMode = externalSlides ? (viewMode === 'slides' ? 'slides' : 'video') : viewMode;
      if (latestCtx?.slidesHost && !latestCtx?.externalRightTabs) {
        latestCtx.slidesHost.hidden = (viewMode === 'video');
      }
      host.querySelectorAll?.('[data-view-mode]').forEach(btn => {
        const active = btn.dataset.viewMode === viewMode;
        btn.setAttribute('aria-pressed', String(active));
        btn.classList.toggle('is-active', active);
      });
    }

    function render(container, ctx) {
      host = container;
      latestCtx = ctx;
      if (!host || !ctx?.course) {
        destroy();
        return;
      }
      host.hidden = false;

      const videoAvailable = hasPlayableVideo(ctx);
      if (!videoAvailable) viewMode = 'slides';
      else if (!videoSpansValid(ctx) && viewMode === 'video') viewMode = 'split';

      const steps = Array.isArray(ctx.session?.steps) ? ctx.session.steps : (ctx.course.steps || []);
      const curIdx = Math.min(Math.max(0, Number(ctx.session?.current_step_index || 0)), Math.max(0, steps.length - 1));
      const curStep = steps[curIdx] || null;
      const doneSet = new Set(ctx.session?.completed_steps || []);
      const stepEvidence = filterStepEvidence(ctx.framework, curStep?.evidence_ids || []);

      const firstSlide = stepEvidence.slides[0] || null;
      if (firstSlide) {
        const curMatches = stepEvidence.slides.some(s =>
          Number(s.page) === slidePage && (!s.asset_id || s.asset_id === activePdfId)
        );
        if (!curMatches) {
          if (firstSlide.asset_id) activePdfId = firstSlide.asset_id;
          slidePage = Number(firstSlide.page) || 1;
          slideTextFallback = false;
        }
      } else {
        const pdfIds = collectPdfIds(ctx, []);
        if (!pdfIds.includes(activePdfId)) activePdfId = pdfIds[0] || '';
      }

      const pairing = ctx.course.pairing_status || 'unverified';
      const passB = ctx.course.pass_b_status === 'deferred_to_m1b'
        ? 'M1a 暂留 [VERIFY] 秒级跳转'
        : (ctx.course.pass_b_status === 'disabled' ? '已关闭视觉补核' : String(ctx.course.pass_b_status || ''));

      // Metadata can arrive after the first render or change on publication while
      // the asset id stays the same. Both transitions require a fresh player.
      const nextAssetKey = videoAvailable
        ? JSON.stringify([ctx.trackId, ctx.course.video_asset_id, ctx.videoAsset || null])
        : '';
      const needRemountPlayer = !host.querySelector?.('[data-stage-top]') || nextAssetKey !== currentAssetKey;
      const externalSlides = Boolean(ctx.slidesHost);

      if (needRemountPlayer) {
        if (player) {
          player.destroy();
          player = null;
        }
        host.innerHTML = `
          <div class="s1-stage-toolbar">
            <label class="s1-autopause-toggle">
              <input type="checkbox" id="s1-autopause-chk" ${autoPause ? 'checked' : ''}>
              <span>到点自动暂停</span>
            </label>
          </div>
          <div class="s1-stage-top" data-stage-top data-view-mode="${esc(externalSlides ? (viewMode === 'slides' ? 'slides' : 'video') : viewMode)}">
            <div class="s1-stage-video-col" data-video-col></div>
            <div class="s1-stage-slides-col" data-slides-col${externalSlides ? ' hidden' : ''}></div>
          </div>
          <div class="s1-stage-bottom">
            <div class="s1-bottom-tabs" role="tablist">
              <button type="button" class="s1-bottom-tab" role="tab" data-bottom-tab="summary">精讲与要点</button>
              <button type="button" class="s1-bottom-tab" role="tab" data-bottom-tab="exercises">随堂练习</button>
              <button type="button" class="s1-bottom-tab" role="tab" data-bottom-tab="transcript">本段逐字稿</button>
            </div>
            <div class="s1-bottom-body" data-bottom-body></div>
          </div>
        `;

        host.querySelectorAll?.('[data-view-mode]').forEach(btn => {
          btn.addEventListener('click', () => {
            viewMode = btn.dataset.viewMode;
            syncViewMode();
            callbacks.onViewModeChange?.(viewMode);
          });
        });
        host.querySelector?.('#s1-autopause-chk')?.addEventListener('change', e => {
          autoPause = Boolean(e.target.checked);
          player?.setAutoPause(autoPause);
        });
        host.querySelector?.('[data-toggle-layout]')?.addEventListener('click', () => {
          callbacks.onToggleLayout?.();
        });
        host.querySelector?.('[data-scroll-tutor]')?.addEventListener('click', () => {
          callbacks.onScrollToTutor?.();
        });
        host.querySelectorAll?.('[data-bottom-tab]').forEach(btn => {
          btn.addEventListener('click', () => {
            bottomTab = btn.dataset.bottomTab;
            updateBottomTabs();
            if (latestCtx) {
              const s = latestCtx.session?.steps?.[latestCtx.session?.current_step_index || 0];
              renderBottomPane(host.querySelector?.('[data-bottom-body]'), latestCtx, filterStepEvidence(latestCtx.framework, s?.evidence_ids || []));
            }
          });
        });

        currentAssetKey = nextAssetKey;
        const videoCol = host.querySelector?.('[data-video-col]');
        const ytMeta = ctx.videoAsset?.youtube || null;
        const hasAssetMeta = Boolean(['upload', 'linked', 'snapshot', 'youtube'].includes(ctx.videoAsset?.source_type) || ytMeta?.video_id);
        const isYouTube = Boolean(ctx.videoAsset?.source_type === 'youtube' || ytMeta?.video_id);
        if (videoAvailable && !hasAssetMeta && videoCol) {
          videoCol.innerHTML = '<div class="s1-stage-empty">正在核对视频来源信息…</div>';
        } else if (videoAvailable && videoCol && (isYouTube ? global.StudyOnePlayer?.createYouTubePlayer : global.StudyOnePlayer?.createLocalVideoPlayer)) {
          const playerOpts = {
            onSelectChapter: ch => {
              if (typeof ch.index === 'number') callbacks.onJumpStep?.(ch.index);
            },
            onCheckpointQuiz: ch => {
              callbacks.onCheckpointQuiz?.(ch);
            },
            onPractice: ch => {
              callbacks.onCheckpointQuiz?.(ch);
            },
            onCheckpointNext: ch => {
              if (ch && typeof ch.index === 'number') {
                callbacks.onJumpStep?.(ch.index + 1, true);
              }
            },
          };
          player = isYouTube
            ? global.StudyOnePlayer.createYouTubePlayer(playerOpts)
            : global.StudyOnePlayer.createLocalVideoPlayer(playerOpts);
          player.setAutoPause(autoPause);
          player.mount(videoCol, isYouTube ? {
            video_id: ytMeta?.video_id || '',
            embed_url: ytMeta?.embed_url || '',
            canonical_url: ytMeta?.canonical_url || '',
            title: ytMeta?.title || ctx.videoAsset?.display_name || 'YouTube 课程视频',
            duration_s: ctx.videoAsset?.duration_s ?? null,
          } : {
            streamUrl: assetStreamUrl(ctx.trackId, ctx.course.video_asset_id),
            duration_s: ctx.videoAsset?.duration_s ?? null,
            video_codec: ctx.videoAsset?.video_codec ?? null,
            audio_codec: ctx.videoAsset?.audio_codec ?? null,
            browser_playable: ctx.videoAsset?.browser_playable ?? null,
          });
        } else if (videoCol) {
          videoCol.innerHTML = `<div class="s1-stage-empty">${videoAvailable ? '正在初始化播放器…' : '本讲为纯课件或无录像模式，已自动聚焦课件原页。'}</div>`;
        }
      }

      if (player) {
        player.setChapters(buildChapters(ctx), curStep?.id || '');
        player.setAutoPause(autoPause);
      }

      syncViewMode();
      updateBottomTabs();

      const slidesTarget = getSlidesTarget(ctx);
      if (ctx.slidesHost && !ctx.externalRightTabs) ctx.slidesHost.hidden = (viewMode === 'video');
      renderSlidesBody(slidesTarget, ctx, stepEvidence.slides);
      renderBottomPane(host.querySelector?.('[data-bottom-body]'), ctx, stepEvidence);
    }

    function updateBottomTabs() {
      host?.querySelectorAll?.('[data-bottom-tab]').forEach(btn => {
        const active = btn.dataset.bottomTab === bottomTab;
        btn.setAttribute('aria-selected', String(active));
        btn.classList.toggle('is-active', active);
      });
    }

    function jumpToEvidence(ev) {
      if (!ev || !latestCtx) return;
      if (ev.kind === 'slide' && ev.page) {
        if (ev.asset_id) activePdfId = String(ev.asset_id);
        slidePage = Number(ev.page) || 1;
        slideTextFallback = false;
        if (viewMode === 'video') {
          viewMode = 'split';
          syncViewMode();
        }
        const curStep = latestCtx.session?.steps?.[latestCtx.session?.current_step_index || 0];
        renderSlidesBody(getSlidesTarget(latestCtx), latestCtx, filterStepEvidence(latestCtx.framework, curStep?.evidence_ids || []).slides);
        return;
      }
      if (ev.kind === 'transcript') {
        highlightSegmentId = ev.segment_id || '';
        bottomTab = 'transcript';
        updateBottomTabs();
        if (hasPlayableVideo(latestCtx) && Number.isFinite(Number(ev.start_s))) {
          if (viewMode === 'slides') {
            viewMode = 'split';
            syncViewMode();
          }
          player?.seek(Number(ev.start_s));
        }
        const curStep = latestCtx.session?.steps?.[latestCtx.session?.current_step_index || 0];
        renderBottomPane(host?.querySelector?.('[data-bottom-body]'), latestCtx, filterStepEvidence(latestCtx.framework, curStep?.evidence_ids || []));
      }
    }

    function seekTo(seconds) {
      if (player && Number.isFinite(Number(seconds))) {
        if (viewMode === 'slides') {
          viewMode = 'split';
          syncViewMode();
        }
        player.seek(Number(seconds));
      }
    }

    function setBottomTab(tab) {
      bottomTab = tab;
      updateBottomTabs();
      if (latestCtx && host) {
        const curStep = latestCtx.session?.steps?.[latestCtx.session?.current_step_index || 0];
        renderBottomPane(host.querySelector?.('[data-bottom-body]'), latestCtx, filterStepEvidence(latestCtx.framework, curStep?.evidence_ids || []));
      }
    }

    function playAt(seconds) {
      if (!player) return;
      if (viewMode === 'slides') {
        viewMode = 'split';
        syncViewMode();
      }
      if (Number.isFinite(Number(seconds))) {
        player.seek(Number(seconds));
      }
      player.play();
    }

    function showCompletedCheckpoint(info = {}) {
      player?.showCompletedBanner?.(info);
    }

    return {
      render,
      destroy,
      jumpToEvidence,
      seekTo,
      playAt,
      showCompletedCheckpoint,
      setBottomTab,
      getState: () => ({ viewMode, bottomTab, slidePage, autoPause, hasPlayer: Boolean(player) }),
    };
  }

  global.StudyOneMediaStage = {
    sourceLabel,
    exerciseKindLabel,
    filterNodeUnits,
    filterNodeVerifyPoints,
    filterStepEvidence,
    createStageController,
  };
})(globalThis);
