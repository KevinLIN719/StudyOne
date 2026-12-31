/* Drag-and-drop entry for layered explanations; hover preview never invokes the model. */
const companionStyle = document.createElement('style');
companionStyle.textContent = `
  #companion {position:relative;flex:none;z-index:35;display:flex;align-items:center;gap:8px;padding:4px 14px 6px;background:transparent;border:0}
  #companion[hidden] {display:none}
  #companion-dock {position:relative;flex:none}
  #companion-dock[hidden] {display:none}
  #companion-dock::before {content:'';position:absolute;left:16px;right:16px;top:0;height:1px;background:var(--line, rgba(169,139,111,.22))}
  body #panel #companion-handle {touch-action:none;background:transparent;border:0;padding:0;width:52px;height:52px;cursor:grab;box-shadow:none;flex:none}
  body #panel #companion-handle:hover:not(:disabled) {background:transparent;border:0;box-shadow:none;transform:translateY(-2px)}
  #companion-handle img {width:100%;height:100%;object-fit:contain;pointer-events:none;user-select:none}
  #companion .companion-speech {align-self:center;flex:1 1 auto;min-width:0;padding:4px 2px}
  #companion small {display:block;color:var(--muted,var(--button-ink));background:transparent;padding:0;font-size:12px;line-height:1.5;white-space:pre-line}
  #companion.dragging {pointer-events:none}
  #companion.dragging #companion-handle {cursor:grabbing}
  .hit.companion-target {background:#efcf8b66;outline:2px solid var(--accent);outline-offset:1px}
`;
document.head.appendChild(companionStyle);

function mascotAsset(kind) {
  if (globalThis.StudyOneMascot?.asset) return globalThis.StudyOneMascot.asset(kind);
  return kind === 'reading' ? './assets/mascots/owl/reading.png' : './assets/mascots/owl/idle.png';
}
function mascotMeta() {
  return globalThis.StudyOneMascot?.current ? globalThis.StudyOneMascot.current() : {
    idleHint: '拖到段落，或选段后点我讲解',
    readingHint: '讲解已展开，可继续拖到下一段',
    readyHint: '本段讲解已就绪，拖到下一段继续',
  };
}

let companionState = 'idle';
const companion = document.createElement('div');
companion.id = 'companion';
const companionDock = document.createElement('div');
companionDock.id = 'companion-dock';
const companionHandle = document.createElement('button');
companionHandle.id = 'companion-handle';
companionHandle.setAttribute('aria-label', '伴读助手讲解选中段落，也可拖到段落上');
const companionImage = document.createElement('img');
companionImage.src = mascotAsset('idle'); companionImage.alt = ''; companionImage.draggable = false;
companionHandle.appendChild(companionImage);
const companionActions = document.createElement('div');
companionActions.className = 'companion-speech';
const companionHint = document.createElement('small');
companionHint.textContent = mascotMeta().idleHint;
companionActions.appendChild(companionHint);
companion.append(companionHandle, companionActions);
companionDock.appendChild(companion); $('#panel').appendChild(companionDock);

function applyMascotVisual() {
  const hiddenByUser = Boolean(globalThis.StudyOneMascot?.isHidden?.());
  const hide = figureMode || hiddenByUser;
  companion.hidden = hide;
  companionDock.hidden = hide;
  if (hide) resetReadingCompanionDrag();
  const meta = mascotMeta();
  companionImage.src = mascotAsset(companionState === 'loading' ? 'reading' : 'idle');
  if (companionState === 'idle') companionHint.textContent = meta.idleHint;
}

let companionDrag = null;
function clearReadingCompanionTarget() {
  pagesEl.querySelectorAll('.companion-target').forEach(el => el.classList.remove('companion-target'));
}
function resetReadingCompanionDrag() {
  const drag = companionDrag; companionDrag = null;
  if (drag && companionHandle.hasPointerCapture(drag.id)) companionHandle.releasePointerCapture(drag.id);
  companion.style.transform = ''; companion.classList.remove('dragging'); clearReadingCompanionTarget();
}
function syncReadingCompanion() {
  const hiddenByUser = Boolean(globalThis.StudyOneMascot?.isHidden?.());
  const hide = figureMode || hiddenByUser;
  companion.hidden = hide;
  companionDock.hidden = hide;
  if (hide) resetReadingCompanionDrag();
}
function setReadingCompanionExplanationStatus(status) {
  companionState = status === 'loading' ? 'loading' : 'idle';
  const meta = mascotMeta();
  companionImage.src = mascotAsset(status === 'loading' ? 'reading' : 'idle');
  if (status === 'ready') companionHint.textContent = meta.readyHint;
  if (status === 'error') companionHint.textContent = '这一段暂时没讲解成功。\n折叠后再展开，可以重试。\n也可以先看看原文。';
}
function explainWithReadingCompanion(idx) {
  if (!state.doc || !state.paras[idx]) {
    companionHint.textContent = '想一起读哪一段？\n先在原文里选一段，再点我。\n也可以直接把我拖过去。';
    return;
  }
  select(idx);
  const drawer = $('#layered-explanation details');
  if (drawer) {
    drawer.open = true;
    drawer.scrollIntoView({block:'nearest'});
    companionState = 'loading';
    companionImage.src = mascotAsset('reading');
    companionHint.textContent = mascotMeta().readingHint;
  }
}
companionHandle.onclick = event => { if (event.detail === 0) explainWithReadingCompanion(state.sel); };
companionHandle.addEventListener('pointerdown', event => {
  if (event.button !== 0 || figureMode) return;
  companionDrag = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false,idx:-1,path:state.path};
  companionHandle.setPointerCapture(event.pointerId);
});
companionHandle.addEventListener('pointermove', event => {
  const drag = companionDrag;
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX-drag.x, dy = event.clientY-drag.y;
  if (!drag.moved && Math.hypot(dx,dy) < 6) return;
  drag.moved = true; companion.classList.add('dragging');
  companion.style.transform = `translate(${dx}px,${dy}px)`;
  clearReadingCompanionTarget();
  const hit = document.elementsFromPoint(event.clientX,event.clientY).find(el => el.matches('.hit'));
  drag.idx = hit ? Number(hit.dataset.i) : -1;
  if (drag.idx >= 0) pagesEl.querySelectorAll(`.hit[data-i="${drag.idx}"]`).forEach(el => el.classList.add('companion-target'));
});
companionHandle.addEventListener('pointerup', event => {
  const drag = companionDrag;
  if (!drag || drag.id !== event.pointerId) return;
  resetReadingCompanionDrag();
  if (drag.path !== state.path) return;
  if (!drag.moved) explainWithReadingCompanion(state.sel);
  else if (drag.idx >= 0) explainWithReadingCompanion(drag.idx);
});
companionHandle.addEventListener('pointercancel', resetReadingCompanionDrag);
companionHandle.addEventListener('lostpointercapture', resetReadingCompanionDrag);
document.addEventListener('keydown', event => { if (event.key === 'Escape') resetReadingCompanionDrag(); });
document.addEventListener('studyone:mascot-change', applyMascotVisual);
if (globalThis.StudyOneMascot?.isHidden?.()) syncReadingCompanion();
