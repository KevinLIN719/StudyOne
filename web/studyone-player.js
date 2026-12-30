/* StudyOne Unified Video Player abstraction (Phase 2A: LocalVideoPlayer; Phase 2B extensible to YouTube) */
(function (global) {
  'use strict';

  function esc(text) {
    return global.StudyOneShell
      ? global.StudyOneShell.escapeHtml(text)
      : String(text ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[ch]));
  }

  function formatClock(seconds) {
    const val = Number(seconds);
    if (!Number.isFinite(val) || val < 0) return '00:00';
    const total = Math.floor(val);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = n => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function createAutoPauseTracker() {
    let chapter = null;
    let enabled = true;
    const pausedIds = new Set();

    return {
      setChapter(next) {
        if (!next || typeof next !== 'object') {
          chapter = null;
          return;
        }
        chapter = {
          id: String(next.id || ''),
          title: String(next.title || ''),
          start_s: Number(next.start_s ?? 0),
          end_s: Number(next.end_s ?? 0),
        };
      },
      getChapter() {
        return chapter;
      },
      setEnabled(flag) {
        enabled = Boolean(flag);
      },
      isEnabled() {
        return enabled;
      },
      resetLatch(id) {
        if (id === undefined || id === null) pausedIds.clear();
        else pausedIds.delete(String(id));
      },
      onSeek(seconds) {
        const pos = Number(seconds);
        if (!chapter || !Number.isFinite(pos)) return;
        if (chapter.end_s > chapter.start_s && pos < chapter.end_s - 0.8) {
          pausedIds.delete(chapter.id);
        }
      },
      onTimeUpdate(currentTime) {
        const pos = Number(currentTime);
        if (!enabled || !chapter || !chapter.id || !Number.isFinite(pos)) {
          return { shouldPause: false, chapter: null };
        }
        if (!(chapter.end_s > chapter.start_s)) {
          return { shouldPause: false, chapter: null };
        }
        if (pausedIds.has(chapter.id)) {
          return { shouldPause: false, chapter: null };
        }
        if (pos >= chapter.end_s - 0.35) {
          pausedIds.add(chapter.id);
          return { shouldPause: true, chapter };
        }
        return { shouldPause: false, chapter: null };
      },
    };
  }

  function createLocalVideoPlayer(options = {}) {
    const tracker = createAutoPauseTracker();
    let container = null;
    let videoEl = null;
    let markerBar = null;
    let bannerEl = null;
    let warnEl = null;
    let errorEl = null;
    let durationHint = 0;
    let chapters = [];
    let activeChapterId = '';
    let source = null;
    let completedNextAction = null;
    let mountEpoch = 0;
    let cleanupDomListeners = null;

    const timeListeners = [];
    const endListeners = [];
    const stateListeners = [];
    const capabilities = Object.freeze({
      canAutoPause: true,
      canSeek: true,
      canCaptureFrames: false,
    });

    function emitState(stateName) {
      for (const cb of stateListeners) cb(stateName);
    }

    function renderWarnings() {
      if (!warnEl) return;
      const messages = [];
      if (source?.browser_playable === false) {
        messages.push(`当前录像编码（${source.video_codec || '未知'}${source.audio_codec ? ' / ' + source.audio_codec : ''}）可能无法在浏览器直接播放，可点击逐字稿与课件原页继续学习。`);
      } else if (source?.video_codec === 'unknown') {
        messages.push('未能解析当前录像容器编码信息；若画面无法播放，请改用标准 H.264/AAC MP4 或对照课件与逐字稿。');
      }
      if (messages.length) {
        warnEl.hidden = false;
        warnEl.textContent = messages.join(' ');
      } else {
        warnEl.hidden = true;
        warnEl.textContent = '';
      }
    }

    function renderMarkers() {
      if (!markerBar) return;
      if (!chapters.length) {
        markerBar.hidden = true;
        markerBar.innerHTML = '';
        return;
      }
      markerBar.hidden = false;
      markerBar.innerHTML = chapters.map((ch, idx) => {
        const start = Math.max(0, Number(ch.start_s || 0));
        const end = Math.max(start, Number(ch.end_s || start));
        const spanWeight = Math.max(1, end - start);
        const cls = [
          's1-player-marker',
          ch.id === activeChapterId ? 'is-active' : '',
          ch.done ? 'is-done' : '',
        ].filter(Boolean).join(' ');
        const cleanTitle = cleanChapterName(ch);
        const tip = `${cleanTitle} ${formatClock(start)}–${formatClock(end)}`;
        return `<button type="button" class="${cls}" data-ch-id="${esc(ch.id)}" data-ch-idx="${idx}" style="flex:${spanWeight.toFixed(2)} 1 0%" title="${esc(tip)}" aria-label="${esc(tip)}"></button>`;
      }).join('');
      const buttons = Array.from(markerBar.querySelectorAll?.('[data-ch-id]') || []);
      buttons.forEach((btn, idx) => {
        btn.addEventListener('click', () => {
          const found = chapters.find(c => c.id === btn.dataset.chId);
          if (!found) return;
          seek(found.start_s);
          options.onSelectChapter?.(found);
        });
        btn.addEventListener('keydown', e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const nextIdx = Math.min(chapters.length - 1, Math.max(0, idx + (e.key === 'ArrowRight' ? 1 : -1)));
          const nextCh = chapters[nextIdx];
          if (!nextCh) return;
          seek(nextCh.start_s);
          options.onSelectChapter?.(nextCh);
          const nextBtns = markerBar?.querySelectorAll?.('[data-ch-id]');
          nextBtns?.[nextIdx]?.focus?.();
        });
      });
    }

    function cleanChapterName(chapter) {
      const raw = String(chapter?.rawTitle || chapter?.title || chapter?.id || '').trim();
      return raw.replace(/^\d+\.\s*/, '') || raw;
    }

    function showCheckpointBanner(chapter) {
      if (!bannerEl) return;
      completedNextAction = null;
      bannerEl.hidden = false;
      if (bannerEl.dataset) bannerEl.dataset.apMode = 'paused';
      const titleEl = bannerEl.querySelector?.('[data-ap-title]');
      if (titleEl) {
        titleEl.textContent = `「${cleanChapterName(chapter)}」讲完了`;
      }
      const quizBtn = bannerEl.querySelector?.('[data-ap-quiz]');
      const nextBtn = bannerEl.querySelector?.('[data-ap-next]');
      const replayBtn = bannerEl.querySelector?.('[data-ap-replay]');
      if (quizBtn) {
        quizBtn.hidden = false;
        quizBtn.textContent = '做随堂练习';
        quizBtn.classList?.add?.('s1-btn-primary');
      }
      if (nextBtn) {
        nextBtn.hidden = false;
        nextBtn.textContent = '继续播放';
        nextBtn.classList?.remove?.('s1-btn-primary');
      }
      if (replayBtn) {
        replayBtn.hidden = false;
      }
    }

    function showCompletedBanner(info = {}) {
      if (!bannerEl) return;
      completedNextAction = typeof info.onNext === 'function' ? info.onNext : null;
      bannerEl.hidden = false;
      if (bannerEl.dataset) bannerEl.dataset.apMode = 'completed';
      const titleEl = bannerEl.querySelector?.('[data-ap-title]');
      if (titleEl) {
        titleEl.textContent = `已完成 ${Number(info.completedCount || 0)}/${Number(info.totalCount || 0)}`;
      }
      const quizBtn = bannerEl.querySelector?.('[data-ap-quiz]');
      const nextBtn = bannerEl.querySelector?.('[data-ap-next]');
      const replayBtn = bannerEl.querySelector?.('[data-ap-replay]');
      if (quizBtn) quizBtn.hidden = true;
      if (replayBtn) replayBtn.hidden = true;
      if (nextBtn) {
        nextBtn.hidden = info.hasNext === false;
        nextBtn.textContent = '继续下一个知识点';
        nextBtn.classList?.add?.('s1-btn-primary');
      }
    }

    function hideCheckpointBanner() {
      completedNextAction = null;
      if (bannerEl) bannerEl.hidden = true;
    }

    function bindVideoEvents(targetVideo, epoch) {
      if (!targetVideo) return () => {};
      const isActive = () => epoch === mountEpoch && videoEl === targetVideo;
      const handlers = [
        ['loadedmetadata', () => {
          if (!isActive()) return;
          if (Number.isFinite(targetVideo.duration) && targetVideo.duration > 0) {
            durationHint = targetVideo.duration;
          }
          renderMarkers();
          emitState('ready');
        }],
        ['play', () => {
          if (!isActive()) return;
          hideCheckpointBanner();
          emitState('playing');
        }],
        ['pause', () => {
          if (!isActive()) return;
          emitState('paused');
        }],
        ['seeking', () => {
          if (!isActive()) return;
          tracker.onSeek(targetVideo.currentTime);
        }],
        ['timeupdate', () => {
          if (!isActive()) return;
          const t = Number(targetVideo.currentTime || 0);
          for (const cb of timeListeners) cb(t);
          const check = tracker.onTimeUpdate(t);
          if (check.shouldPause) {
            pause();
            showCheckpointBanner(check.chapter);
            for (const cb of endListeners) cb(check.chapter);
          }
        }],
        ['error', () => {
          if (!isActive() || !errorEl) return;
          errorEl.hidden = false;
          errorEl.textContent = '视频加载失败（可能已移除本机目录授权、源文件移动或编码不受支持）。可先通过课件原页与逐字稿继续学习。';
          emitState('error');
        }],
      ];
      for (const [type, fn] of handlers) {
        targetVideo.addEventListener?.(type, fn);
      }
      return () => {
        for (const [type, fn] of handlers) {
          targetVideo.removeEventListener?.(type, fn);
        }
      };
    }

    function mount(host, nextSource) {
      destroy();
      const myEpoch = ++mountEpoch;
      container = host;
      source = nextSource || null;
      durationHint = Number(source?.duration_s || 0);
      if (!container) return;

      const streamUrl = String(source?.streamUrl || '');
      container.innerHTML = `
        <div class="s1-player-wrap">
          <div class="s1-player-warn" data-player-warn hidden></div>
          <video class="s1-video-el" controls preload="metadata" playsinline src="${esc(streamUrl)}"></video>
          <div class="s1-player-error" data-player-error hidden></div>
          <div class="s1-player-markers" data-player-markers hidden aria-label="知识点时间分段"></div>
          <div class="s1-autopause-banner" id="s1-autopause-banner" hidden>
            <div class="s1-ap-copy">
              <strong data-ap-title></strong>
            </div>
            <div class="s1-ap-actions">
              <button type="button" class="s1-btn s1-btn-primary s1-btn-sm" data-ap-quiz>做随堂练习</button>
              <button type="button" class="s1-btn s1-btn-sm" data-ap-next>继续播放</button>
              <button type="button" class="s1-btn s1-btn-sm" data-ap-replay>重播本段</button>
            </div>
          </div>
        </div>
      `;

      videoEl = container.querySelector?.('.s1-video-el') || null;
      markerBar = container.querySelector?.('[data-player-markers]') || null;
      bannerEl = container.querySelector?.('#s1-autopause-banner') || null;
      warnEl = container.querySelector?.('[data-player-warn]') || null;
      errorEl = container.querySelector?.('[data-player-error]') || null;

      const quizBtn = container.querySelector?.('[data-ap-quiz]') || null;
      const nextBtn = container.querySelector?.('[data-ap-next]') || null;
      const replayBtn = container.querySelector?.('[data-ap-replay]') || null;

      const onQuizClick = () => {
        if (myEpoch !== mountEpoch) return;
        hideCheckpointBanner();
        options.onCheckpointQuiz?.(tracker.getChapter());
      };
      const onNextClick = () => {
        if (myEpoch !== mountEpoch) return;
        const mode = bannerEl?.dataset?.apMode || 'paused';
        const customNext = completedNextAction;
        hideCheckpointBanner();
        if (mode === 'completed') {
          if (customNext) customNext();
          else options.onCheckpointNext?.(tracker.getChapter());
        } else {
          play();
          options.onCheckpointContinue?.(tracker.getChapter());
        }
      };
      const onReplayClick = () => {
        if (myEpoch !== mountEpoch) return;
        const ch = tracker.getChapter();
        hideCheckpointBanner();
        if (ch) {
          tracker.resetLatch(ch.id);
          seek(ch.start_s);
          play();
        }
      };

      quizBtn?.addEventListener?.('click', onQuizClick);
      nextBtn?.addEventListener?.('click', onNextClick);
      replayBtn?.addEventListener?.('click', onReplayClick);

      renderWarnings();
      const unbindVideo = bindVideoEvents(videoEl, myEpoch);
      cleanupDomListeners = () => {
        unbindVideo();
        quizBtn?.removeEventListener?.('click', onQuizClick);
        nextBtn?.removeEventListener?.('click', onNextClick);
        replayBtn?.removeEventListener?.('click', onReplayClick);
      };
      renderMarkers();
    }

    function play() {
      if (!videoEl || typeof videoEl.play !== 'function') return;
      const result = videoEl.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    }

    function pause() {
      if (!videoEl || typeof videoEl.pause !== 'function') return;
      videoEl.pause();
    }

    function seek(seconds) {
      const target = Math.max(0, Number(seconds || 0));
      tracker.onSeek(target);
      hideCheckpointBanner();
      if (videoEl) {
        try {
          videoEl.currentTime = target;
        } catch { /* metadata not ready yet */ }
      }
      for (const cb of timeListeners) cb(target);
    }

    function getCurrentTime() {
      return Number(videoEl?.currentTime || 0);
    }

    function setChapters(list, nextActiveId) {
      chapters = Array.isArray(list) ? list : [];
      activeChapterId = String(nextActiveId || '');
      const active = chapters.find(c => c.id === activeChapterId) || null;
      tracker.setChapter(active);
      renderMarkers();
    }

    function setAutoPause(enabled) {
      tracker.setEnabled(enabled);
    }

    function destroy() {
      mountEpoch += 1;
      completedNextAction = null;
      if (cleanupDomListeners) {
        try { cleanupDomListeners(); } catch { /* ignore */ }
        cleanupDomListeners = null;
      }
      if (videoEl) {
        try { videoEl.pause?.(); } catch { /* ignore */ }
        try { videoEl.removeAttribute?.('src'); } catch { /* ignore */ }
        try { videoEl.load?.(); } catch { /* ignore */ }
      }
      if (container) container.innerHTML = '';
      videoEl = null;
      markerBar = null;
      bannerEl = null;
      warnEl = null;
      errorEl = null;
      container = null;
      source = null;
    }

    return {
      capabilities,
      mount,
      play,
      pause,
      seek,
      getCurrentTime,
      setChapters,
      setAutoPause,
      showCompletedBanner,
      hideCheckpointBanner,
      onTimeUpdate(cb) { if (typeof cb === 'function') timeListeners.push(cb); },
      onChapterEnd(cb) { if (typeof cb === 'function') endListeners.push(cb); },
      onStateChange(cb) { if (typeof cb === 'function') stateListeners.push(cb); },
      destroy,
    };
  }

  function parseYouTubeId(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
    try {
      const u = new URL(text);
      const host = u.hostname.toLowerCase();
      if (host === 'youtu.be') {
        const id = u.pathname.replace(/^\/+/, '').split('/')[0];
        return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
      }
      if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'www.youtube-nocookie.com') {
        const v = u.searchParams.get('v');
        if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
        const m = u.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/);
        if (m) return m[1];
      }
    } catch { /* invalid URL */ }
    return '';
  }

  let ytApiPromise = null;
  function ensureYouTubeApi() {
    if (global.YT && typeof global.YT.Player === 'function') {
      return Promise.resolve(global.YT);
    }
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise((resolve) => {
      if (!global.document?.createElement) {
        resolve(null);
        return;
      }
      const prevReady = global.onYouTubeIframeAPIReady;
      global.onYouTubeIframeAPIReady = () => {
        if (typeof prevReady === 'function') prevReady();
        resolve(global.YT || null);
      };
      const existing = global.document.querySelector?.('script[src*="youtube.com/iframe_api"]');
      if (!existing) {
        const script = global.document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.onerror = () => resolve(null);
        (global.document.head || global.document.body || global.document.documentElement)?.appendChild?.(script);
      }
      setTimeout(() => resolve(global.YT?.Player ? global.YT : null), 6000);
    });
    return ytApiPromise;
  }

  function createYouTubePlayer(options = {}) {
    const tracker = createAutoPauseTracker();
    let container = null;
    let iframeEl = null;
    let ytPlayer = null;
    let markerBar = null;
    let bannerEl = null;
    let pollTimer = null;
    let chapters = [];
    let activeChapterId = '';
    let source = null;
    let currentTimeFallback = 0;
    let completedNextAction = null;
    let mountEpoch = 0;

    const timeListeners = [];
    const endListeners = [];
    const stateListeners = [];
    const capabilities = Object.freeze({
      canAutoPause: true,
      canSeek: true,
      canCaptureFrames: false,
      platform: 'youtube',
    });

    function emitState(stateName) {
      for (const cb of stateListeners) cb(stateName);
    }

    function cleanTitle(ch) {
      return String(ch?.title || '').replace(/^[^·]*·\s*/, '') || '本段知识点';
    }

    function renderMarkers() {
      if (!markerBar) return;
      if (!chapters.length) {
        markerBar.hidden = true;
        markerBar.innerHTML = '';
        return;
      }
      markerBar.hidden = false;
      markerBar.innerHTML = chapters.map((ch, idx) => {
        const start = Math.max(0, Number(ch.start_s || 0));
        const end = Math.max(start, Number(ch.end_s || start));
        const spanWeight = Math.max(1, end - start);
        const cls = [
          's1-player-marker',
          ch.id === activeChapterId ? 'is-active' : '',
          ch.done ? 'is-done' : '',
        ].filter(Boolean).join(' ');
        const tip = `${cleanTitle(ch)} ${formatClock(start)}–${formatClock(end)}`;
        return `<button type="button" class="${cls}" data-ch-id="${esc(ch.id)}" data-ch-idx="${idx}" style="flex:${spanWeight.toFixed(2)} 1 0%" title="${esc(tip)}" aria-label="${esc(tip)}"></button>`;
      }).join('');
      Array.from(markerBar.querySelectorAll?.('[data-ch-id]') || []).forEach(btn => {
        btn.addEventListener('click', () => {
          const found = chapters.find(c => c.id === btn.dataset.chId);
          if (!found) return;
          seek(found.start_s);
          options.onSelectChapter?.(found);
        });
      });
    }

    function hideCheckpointBanner() {
      if (!bannerEl) return;
      completedNextAction = null;
      bannerEl.hidden = true;
      bannerEl.innerHTML = '';
    }

    function showAutoPauseBanner(chapter) {
      if (!bannerEl || !chapter) return;
      bannerEl.hidden = false;
      bannerEl.innerHTML = `
        <span class="s1-autopause-text">「${esc(cleanTitle(chapter))}」讲完了</span>
        <span class="s1-autopause-actions">
          <button type="button" class="s1-btn s1-btn-primary s1-btn-sm" data-ap="practice">做随堂练习</button>
          <button type="button" class="s1-btn s1-btn-sm" data-ap="continue">继续播放</button>
          <button type="button" class="s1-btn s1-btn-sm" data-ap="replay">重播本段</button>
        </span>
      `;
      bannerEl.querySelector('[data-ap="practice"]')?.addEventListener('click', () => {
        options.onPractice?.(chapter);
      });
      bannerEl.querySelector('[data-ap="continue"]')?.addEventListener('click', () => {
        hideCheckpointBanner();
        play();
      });
      bannerEl.querySelector('[data-ap="replay"]')?.addEventListener('click', () => {
        hideCheckpointBanner();
        tracker.resetLatch(chapter.id);
        seek(chapter.start_s);
        play();
      });
    }

    function showCompletedBanner(doneCount, totalCount, nextChapter, onNext) {
      if (!bannerEl) return;
      completedNextAction = typeof onNext === 'function' ? onNext : null;
      bannerEl.hidden = false;
      bannerEl.innerHTML = `
        <span class="s1-autopause-text">已完成 ${Number(doneCount || 0)}/${Number(totalCount || 0)}</span>
        <span class="s1-autopause-actions">
          ${nextChapter ? '<button type="button" class="s1-btn s1-btn-primary s1-btn-sm" data-ap="next">继续下一个知识点</button>' : '<button type="button" class="s1-btn s1-btn-sm" data-ap="dismiss">收起</button>'}
        </span>
      `;
      bannerEl.querySelector('[data-ap="next"]')?.addEventListener('click', () => {
        hideCheckpointBanner();
        if (completedNextAction) completedNextAction(nextChapter);
      });
      bannerEl.querySelector('[data-ap="dismiss"]')?.addEventListener('click', hideCheckpointBanner);
    }

    function tickTime() {
      const now = getCurrentTime();
      for (const cb of timeListeners) cb(now);
      const hit = tracker.onTimeUpdate(now);
      if (hit.shouldPause) {
        pause();
        showAutoPauseBanner(hit.chapter);
        for (const cb of endListeners) cb(hit.chapter);
      }
    }

    function stopPoll() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function startPoll(forEpoch = mountEpoch) {
      if (forEpoch !== mountEpoch || !container) return;
      stopPoll();
      pollTimer = setInterval(() => {
        if (forEpoch !== mountEpoch || !container) {
          stopPoll();
          return;
        }
        tickTime();
      }, 250);
    }

    function mount(el, src = {}) {
      destroy();
      const myEpoch = ++mountEpoch;
      container = el;
      source = src || {};
      if (!container) return { videoEl: null };
      const videoId = parseYouTubeId(source.video_id || source.url || source.embed_url || '');
      const iframeId = `s1-yt-frame-${Math.random().toString(36).slice(2, 8)}`;
      const embedUrl = source.embed_url || (videoId
        ? `https://www.youtube-nocookie.com/embed/${videoId}?enablejsapi=1&rel=0`
        : '');
      const watchUrl = source.canonical_url || (videoId ? `https://www.youtube.com/watch?v=${videoId}` : '');
      container.innerHTML = `
        <div class="s1-player-wrap s1-player-youtube">
          <div class="s1-player-video-box">
            <iframe id="${esc(iframeId)}" class="s1-player-iframe" src="${esc(embedUrl)}"
              title="${esc(source.title || 'YouTube 课程视频')}"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
          </div>
          <div class="s1-player-markers" hidden></div>
          <div class="s1-autopause-banner" id="s1-autopause-banner" hidden></div>
          ${watchUrl ? `<div class="s1-player-yt-foot"><a class="s1-link" href="${esc(watchUrl)}" target="_blank" rel="noopener noreferrer">在 YouTube 打开原视频 ↗</a></div>` : ''}
        </div>
      `;
      iframeEl = container.querySelector(`#${iframeId}`);
      markerBar = container.querySelector('.s1-player-markers');
      bannerEl = container.querySelector('.s1-autopause-banner');
      renderMarkers();
      if (videoId && iframeEl) {
        void ensureYouTubeApi().then(YT => {
          if (myEpoch !== mountEpoch || !YT?.Player || !iframeEl || !container) return;
          try {
            const createdPlayer = new YT.Player(iframeId, {
              events: {
                onReady: () => {
                  if (myEpoch !== mountEpoch || ytPlayer !== createdPlayer) return;
                  emitState('ready');
                },
                onStateChange: (ev) => {
                  if (myEpoch !== mountEpoch || ytPlayer !== createdPlayer) return;
                  if (ev?.data === YT.PlayerState?.PLAYING) {
                    emitState('playing');
                    startPoll(myEpoch);
                  } else if (ev?.data === YT.PlayerState?.PAUSED) {
                    emitState('paused');
                    stopPoll();
                  } else if (ev?.data === YT.PlayerState?.ENDED) {
                    emitState('ended');
                    stopPoll();
                  }
                },
              },
            });
            if (myEpoch !== mountEpoch) {
              try { createdPlayer?.destroy?.(); } catch { /* ignore */ }
              return;
            }
            ytPlayer = createdPlayer;
          } catch { /* fallback to native iframe controls */ }
        });
      }
      return { videoEl: iframeEl };
    }

    function play() {
      try { ytPlayer?.playVideo?.(); } catch { /* ignore */ }
    }

    function pause() {
      try { ytPlayer?.pauseVideo?.(); } catch { /* ignore */ }
    }

    function seek(seconds) {
      const target = Math.max(0, Number(seconds || 0));
      currentTimeFallback = target;
      tracker.onSeek(target);
      hideCheckpointBanner();
      try { ytPlayer?.seekTo?.(target, true); } catch { /* ignore */ }
      for (const cb of timeListeners) cb(target);
    }

    function getCurrentTime() {
      try {
        if (ytPlayer && typeof ytPlayer.getCurrentTime === 'function') {
          const val = Number(ytPlayer.getCurrentTime());
          if (Number.isFinite(val)) return val;
        }
      } catch { /* ignore */ }
      return currentTimeFallback;
    }

    function setChapters(list, nextActiveId) {
      chapters = Array.isArray(list) ? list : [];
      activeChapterId = String(nextActiveId || '');
      const active = chapters.find(c => c.id === activeChapterId) || null;
      tracker.setChapter(active);
      renderMarkers();
    }

    function setAutoPause(enabled) {
      tracker.setEnabled(enabled);
    }

    function destroy() {
      mountEpoch += 1;
      completedNextAction = null;
      stopPoll();
      try { ytPlayer?.destroy?.(); } catch { /* ignore */ }
      ytPlayer = null;
      if (container) container.innerHTML = '';
      iframeEl = null;
      markerBar = null;
      bannerEl = null;
      container = null;
      source = null;
    }

    return {
      capabilities,
      mount,
      play,
      pause,
      seek,
      getCurrentTime,
      setChapters,
      setAutoPause,
      showCompletedBanner,
      hideCheckpointBanner,
      onTimeUpdate(cb) { if (typeof cb === 'function') timeListeners.push(cb); },
      onChapterEnd(cb) { if (typeof cb === 'function') endListeners.push(cb); },
      onStateChange(cb) { if (typeof cb === 'function') stateListeners.push(cb); },
      destroy,
    };
  }

  function createPlayer(type = 'local', options = {}) {
    if (type === 'local') return createLocalVideoPlayer(options);
    if (type === 'youtube') return createYouTubePlayer(options);
    throw new Error(`暂不支持播放器类型：${type}`);
  }

  global.StudyOnePlayer = {
    formatClock,
    parseYouTubeId,
    createAutoPauseTracker,
    createLocalVideoPlayer,
    createYouTubePlayer,
    createPlayer,
  };
})(globalThis);
