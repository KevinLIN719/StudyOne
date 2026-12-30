/* Document/session scoped discussions. Only an explicit send invokes AI. */
(() => {
  const text = (tag, value, parent) => { const el = document.createElement(tag); el.textContent = value; parent.append(el); return el; };
  globalThis.updateAskScope = function updateAskScope() {
    const root = document.querySelector('#ask-scope');
    if (!root) return;
    const p = state?.paras?.[state.sel];
    root.replaceChildren();
    if (!p) return;
    text('span', `关联原文：第 ${p.page} 页 · 第 ${state.sel + 1} 段`, root);
    text('button', '×', root).onclick = () => {
      if (typeof clearParagraphSelection === 'function') clearParagraphSelection();
      globalThis.updateAskScope();
    };
    text('button', '查看本段', root).onclick = () => {
      if (typeof showTab === 'function') showTab('para');
    };
  };
  const pane = document.querySelector('#askbox');
  if (!pane) return;
  const bar = document.createElement('div'); bar.className = 'discussion-tools';
  const historyButton = text('button', '会话 ▾', bar);
  const newButton = text('button', '新讨论', bar);
  const list = text('div', '', bar); list.hidden = true;
  list.setAttribute?.('data-list', ''); historyButton.setAttribute?.('data-history', '');
  pane.querySelector('.body').prepend(bar);
  const history = document.querySelector('#askhist'), input = document.querySelector('#askq');
  const send = document.querySelector('#askgo'), status = document.querySelector('#askhint');
  send.textContent = '发送';
  const stop = document.createElement('button'); stop.textContent = '停止'; stop.hidden = true; send.after(stop);
  const latest = text('button', '查看最新消息 ↓', pane.querySelector('.body')); latest.hidden = true;
  latest.className = 'discussion-latest'; latest.style.order = '1';
  const nearBottom = () => history.scrollHeight - history.scrollTop - history.clientHeight < 80;
  function follow(force = false) { if (force) { history.scrollTop = history.scrollHeight; latest.hidden = true; } else latest.hidden = false; }
  latest.onclick = () => follow(true);
  history.addEventListener('scroll', () => { if (nearBottom()) latest.hidden = true; });
  let path = '', documentToken, sid = null, items = [], attachments = [], epoch = 0, loadVersion = 0, running = null;
  const drafts = new Map(), reviews = new Map();
  const key = () => JSON.stringify([path, sid]);
  const stamp = () => ({path, sid, epoch, token: state.annoToken});
  const current = s => s.path === state.path && s.path === path && s.sid === sid && s.epoch === epoch && s.token === state.annoToken;
  const previews = document.createElement('div'); previews.id = 'discussion-attachments'; input.before(previews);
  const upload = document.createElement('input'); upload.type = 'file'; upload.accept = 'image/png,image/jpeg,image/webp'; upload.hidden = true;
  const addImage = document.createElement('button'); addImage.textContent = '图片'; addImage.type = 'button'; send.before(addImage, upload);
  addImage.onclick = () => upload.click();
  function showImages(parent, images, removable = false) {
    for (const [index, image] of images.entries()) {
      const box = document.createElement('figure');
      const img = document.createElement('img');
      // Saved/legacy URLs are untrusted too; never load arbitrary remote resources.
      if (/^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=\s]+$/i.test(image.url || '')) img.src = image.url;
      img.alt = image.label || '讨论图片'; box.append(img);
      if (image.page && image.bounds) img.onclick = () => locateFigureRecord(image);
      if (removable) text('button', '移除', box).onclick = () => { attachments.splice(index, 1); renderAttachments(); saveDraft(); };
      parent.append(box);
    }
  }
  function renderAttachments() {
    previews.replaceChildren();
    text('small', attachments.length ? `本轮新附图：${attachments.length} 张（仅发送这些图片）` : '本轮未附新图；不会自动沿用历史图片', previews);
    showImages(previews, attachments, true);
  }
  function saveDraft() { if (path) drafts.set(key(), {value: input.value, images: attachments.slice()}); }
  input.addEventListener('input', saveDraft);
  function restoreDraft() {
    const draft = drafts.get(key()); input.value = draft?.value || ''; attachments = draft?.images.slice() || [];
    input.dispatchEvent(new Event('input', {bubbles:true})); renderAttachments();
  }
  function remember() { try { localStorage.setItem('discussion:' + location.pathname + ':' + path, sid || ''); } catch (_) {} }
  function changeSession(next, fresh = false) {
    saveDraft(); epoch++; loadVersion++; running?.controller.abort(); running = null;
    sid = next; if (fresh) drafts.delete(key());
    send.disabled = false; stop.hidden = true; status.textContent = ''; latest.hidden = true;
    remember(); restoreDraft(); render();
  }
  async function attachFile(file) {
    const owner = stamp();
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 1_400_000) throw new Error('请选择小于 1.4 MB 的 PNG/JPEG/WebP 图片');
    if (attachments.length >= 2) throw new Error('每条消息最多两张图片');
    const url = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
    if (!current(owner)) return;
    if (attachments.length >= 2) throw new Error('每条消息最多两张图片');
    attachments.push({url, label:file.name || '粘贴图片'}); renderAttachments(); saveDraft();
  }
  upload.onchange = async () => { const owner = stamp(); try { if (upload.files[0]) await attachFile(upload.files[0]); } catch(e) { if (current(owner)) status.textContent=e.message; } finally { if (current(owner)) upload.value=''; } };
  input.addEventListener('paste', async e => {
    const files = [...(e.clipboardData?.files || [])]; if (!files.length) return;
    const owner = stamp(); e.preventDefault();
    try { for (const file of files) { if (!current(owner)) break; await attachFile(file); } } catch(e) { if (current(owner)) status.textContent=e.message; }
  });
  const api = async (data, requestPath = path, signal) => {
    const response = await fetch('/api/discussion', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({path:requestPath, ...data}), signal});
    if (!response.ok) throw new Error((await response.json()).error || '请求失败'); return response;
  };
  function notify(paperId, sessionId) { if (typeof window !== 'undefined' && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('s1:discussion-changed', {detail:{paperId, sessionId}})); }
  function renderMarkupSafe(root, content) { if (typeof renderDiscussionMarkup === 'function') renderDiscussionMarkup(root, content); else root.textContent = content || ''; }
  function syncAsks() { state.asks = items.flatMap(s => (s.messages || []).map(r => ({...r, discussion_id:s.id, discussion_title:s.title}))); }
  function message(parent, role, content) {
    const block = document.createElement('section'); block.className = 'discussion-bubble discussion-' + role;
    text('small', role === 'user' ? '你' : 'AI', block);
    const body = text('div', '', block); body.className = 'discussion-content'; renderMarkupSafe(body, content);
    parent.append(block); return body;
  }
  function renderRecord(card, record) {
    card.dataset.askId = record.id;
    const user = message(card, 'user', record.q); showImages(user, record.images || []);
    text('small', record.images?.length ? `本轮新附图：${record.images.length} 张` : record.uses_image ? '旧记录：使用了历史图片，本轮没有新附图' : '本轮未附新图', user);
    const answer = message(card, 'assistant', ''); renderAskAnswer(answer, record);
    const review = text('button', record.uses_image ? '核对原文文字' : '核对原文', answer);
    const owner = stamp();
    review.onclick = async () => {
      review.disabled = true;
      try {
        const response = await fetch('/api/ask-check', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({path:owner.path, ask_id:record.id})});
        const result = await response.json(); if (!response.ok || !result.review) throw new Error(result.error || '核查失败');
        const cache = reviews.get(owner.path) || {}; cache[result.review.id || record.id] = result.review; reviews.set(owner.path, cache);
        if (owner.path === state.path) state.askReviews = {...state.askReviews, ...cache};
        if (!current(owner)) return;
        renderAskAnswer(answer, record);
        answer.querySelectorAll('details.claim-evidence').forEach(d => { d.open = true; });
        review.textContent = '已完成核对'; answer.append(review);
      } catch(e) { if (current(owner)) { status.textContent=e.message; review.disabled=false; } }
    };
  }
  function render() {
    const scroll = history.scrollTop; history.replaceChildren();
    const session = items.find(x => x.id === sid); historyButton.textContent = (session?.title || '新讨论') + ' ▾';
    for (const record of session?.messages || []) { const card = document.createElement('article'); card.className='discussion-message'; renderRecord(card,record); history.append(card); }
    history.scrollTop = scroll;
    list.replaceChildren();
    for (const session of items) {
      const row = document.createElement('div');
      text('button', session.title || '讨论', row).onclick = () => { changeSession(session.id); list.hidden=true; };
      for (const [label, action] of [['改名','rename'],['删除','delete']]) {
        const button = text('button',label,row);
        button.onclick = async () => {
          const owner = stamp();
          const title = action === 'rename' ? prompt('讨论名称',session.title) : null;
          if (action === 'rename' && title === null) return;
          if (action === 'delete' && !confirm('删除这个讨论？')) return;
          button.disabled=true;
          try {
            await api({action,session_id:session.id,title},owner.path);
            if (owner.path !== state.path || owner.epoch !== epoch) return;
            if (action === 'delete') {
              drafts.delete(JSON.stringify([path,session.id]));
              if (sid === session.id) { input.value=''; attachments=[]; changeSession(null,true); }
            }
            await load(); notify(owner.path,session.id);
          } catch(e) { if (current(owner)) { status.textContent=e.message; button.disabled=false; } }
        };
      }
      list.append(row);
    }
  }
  async function load(openId = null) {
    const owner = stamp(), version = ++loadVersion;
    try {
      const data = await (await api({action:'list'},owner.path)).json();
      if (!current(owner) || version !== loadVersion) return;
      items = (data.sessions || []).filter(s => !s.deleted);
      const target = openId && items.find(s => (s.messages || []).some(r => r.id === openId));
      if (target && target.id !== sid) changeSession(target.id);
      if (sid && !items.some(s => s.id === sid) && !running) changeSession(null);
      state.askReviews = {...state.askReviews, ...reviews.get(path)};
      syncAsks();
      if (!running) { const followBottom=nearBottom(); render(); if (followBottom) follow(true); }
      if (openId) [...history.querySelectorAll('.discussion-message')].find(el => el.dataset.askId === openId)?.scrollIntoView({block:'nearest'});
    } catch(e) { if (current(owner) && version === loadVersion) status.textContent=e.message; }
  }
  historyButton.onclick = () => { list.hidden=!list.hidden; };
  newButton.onclick = () => { changeSession(null,true); input.focus(); };
  stop.onclick = async () => {
    const job=running; if (!job) return;
    try { await api({action:'stop',session_id:job.sid},job.path); if (running===job) status.textContent='正在停止…'; }
    catch(e) { if (running===job) status.textContent=e.message; }
  };
  async function submit() {
    if (path !== state.path || running) return;
    const question=input.value.trim() || (attachments.length ? '请解读这张图，说明图中信息、结论与不确定性。' : '');
    if (!question) return;
    if (!sid) {
      try { const draft=drafts.get(key()); sid=crypto.randomUUID().replaceAll('-',''); if(draft) drafts.set(key(),draft); remember(); }
      catch { status.textContent='无法创建讨论，请使用 localhost 打开'; return; }
    }
    const owner=stamp(), job={...owner, controller:typeof AbortController==='function'?new AbortController():{signal:undefined,abort(){}}}; running=job; loadVersion++;
    const submittedImages=attachments.slice(), submittedDraft=input.value;
    input.value=''; attachments=[]; saveDraft(); renderAttachments();
    send.disabled=true; stop.hidden=false;
    const card=document.createElement('article'); card.className='discussion-message';
    const user=message(card,'user',question); showImages(user,submittedImages);
    const output=message(card,'assistant',''); history.append(card); follow(true);
    status.textContent='等待模型名额';
    let reader, completed=false, content='';
    const consume = line => {
      if (!line.trim() || !current(owner) || running!==job) return;
      const event=JSON.parse(line);
      if (event.session_id && event.session_id!==job.sid) throw new Error('讨论标识不匹配，请重新打开会话');
      if (event.status) status.textContent=event.status;
      if (event.delta) { const bottom=nearBottom(); content+=event.delta; renderMarkupSafe(output,content); follow(bottom); status.textContent='正在回答 · 未核对原文'; }
      if (event.error) throw new Error(event.error);
      if (event.record) {
        completed=true;
        let session=items.find(s=>s.id===sid);
        if (!session) { session={id:sid,title:event.record.discussion_title || event.title || question,messages:[]}; items.push(session); }
        session.title=event.session?.title || event.record.discussion_title || event.title || session.title;
        if (!session.messages.some(r=>r.id===event.record.id)) session.messages.push(event.record);
        const bottom=nearBottom(); card.replaceChildren(); renderRecord(card,event.record); follow(bottom);
        historyButton.textContent=session.title+' ▾'; syncAsks(); notify(owner.path,job.sid);
        status.textContent='回答完成 · 可按需核对原文';
      }
    };
    try {
      const response=await api({action:'send',session_id:job.sid,question,images:submittedImages,idx:state.sel>=0?state.sel:null},job.path,job.controller.signal);
      reader=response.body.getReader(); const decoder=new TextDecoder(); let buffer='';
      while (current(owner) && running===job) {
        const chunk=await reader.read(); if (!current(owner) || running!==job) break;
        buffer+=decoder.decode(chunk.value || new Uint8Array(),{stream:!chunk.done});
        let newline; while ((newline=buffer.indexOf('\n'))>=0) { consume(buffer.slice(0,newline)); buffer=buffer.slice(newline+1); }
        if (chunk.done) { consume(buffer); break; }
      }
      if (current(owner) && !completed) throw new Error('连接中断，请重新打开会话确认保存状态');
    } catch(e) {
      if (current(owner) && running===job) {
        status.textContent=e.message;
        if (!completed && !input.value && !attachments.length) { input.value=submittedDraft; attachments=submittedImages; saveDraft(); renderAttachments(); }
      }
    } finally {
      if (reader && typeof reader.cancel === 'function') await reader.cancel().catch(()=>{});
      if (running===job && current(owner)) { running=null; send.disabled=false; stop.hidden=true; if (completed) await load(); }
    }
  }
  send.addEventListener('click',e=>{e.stopImmediatePropagation(); submit();},true);
  input.addEventListener('keydown',e=>{if(e.key==='Enter' && (e.ctrlKey || e.metaKey)){e.stopImmediatePropagation();e.preventDefault();submit();}},true);
  globalThis.discussFigureRegion = async function(region,label='图表区域') {
    if (running) { status.textContent='请等待当前回答完成或停止后再附图'; return; }
    const owner=stamp(), doc=state.doc;
    if (typeof setSidebarCollapsed==='function') setSidebarCollapsed(false);
    showTab('ask'); status.textContent='正在提取图表预览…';
    try {
      if (!doc || !Array.isArray(region.bounds) || region.bounds.length!==4) throw new Error('图表范围无效');
      const page=await doc.getPage(Number(region.page)), base=page.getViewport({scale:1});
      if (!current(owner) || doc!==state.doc) return;
      const viewport=page.getViewport({scale:Math.min(2,2048/base.width,2048/base.height)});
      const canvas=document.createElement('canvas'); canvas.width=Math.ceil(viewport.width); canvas.height=Math.ceil(viewport.height);
      await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      if (!current(owner) || doc!==state.doc || running) return;
      const b=region.bounds.map(n=>Math.max(0,Math.min(1,Number(n))));
      if (!b.every(Number.isFinite) || b[2]<=b[0] || b[3]<=b[1]) throw new Error('图表范围无效');
      const crop=document.createElement('canvas'); crop.width=Math.max(1,Math.ceil((b[2]-b[0])*canvas.width)); crop.height=Math.max(1,Math.ceil((b[3]-b[1])*canvas.height));
      crop.getContext('2d').drawImage(canvas,b[0]*canvas.width,b[1]*canvas.height,crop.width,crop.height,0,0,crop.width,crop.height);
      const url=crop.toDataURL('image/png');
      if (url.length>2_000_000) throw new Error('图像过大，请框选更小的区域');
      if (attachments.length>=2) throw new Error('请先发送或移除已有图片');
      attachments.push({url,label:`第 ${region.page} 页 · ${label}`,page:Number(region.page),bounds:b}); renderAttachments(); saveDraft();
      status.textContent='新附图已预览；点击发送后才会解读。'; input.focus();
    } catch(e) { if(current(owner)) status.textContent=e.message; }
  };
  const original=renderAsks;
  renderAsks=function(openId=null) {
    if (path!==state.path || documentToken!==state.annoToken) {
      saveDraft(); epoch++; loadVersion++; running?.controller.abort(); running=null;
      path=state.path; documentToken=state.annoToken; sid=null; items=[];
      try { sid=localStorage.getItem('discussion:'+location.pathname+':'+path)||null; } catch (_) {}
      send.disabled=false; stop.hidden=true; status.textContent=''; latest.hidden=true; upload.value=''; restoreDraft(); history.replaceChildren();
    }
    if (!state.path) return original();
    return load(openId);
  };
  const style = document.createElement('style');
  style.textContent = '#panel #askbox.on{display:flex;overflow:hidden}#askbox>.body{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;box-sizing:border-box}#askhist{order:1;flex:1;min-height:0;overflow:auto}#ask-scope{order:2}#askq{order:3;flex-shrink:0;background:var(--paper);color:var(--ink)}#askrow{order:4;flex-shrink:0}.discussion-tools{display:flex;gap:8px;flex-wrap:wrap;position:relative}.discussion-tools [data-list]{flex-basis:100%;max-height:240px;overflow:auto}.discussion-tools [data-list]>div{display:flex;gap:5px}.discussion-tools [data-list]>div>button:first-child{flex:1;text-align:left}.discussion-message{padding:16px 0;border-bottom:1px solid var(--line,#ddd)}.discussion-message>strong{display:block;margin-bottom:12px}.discussion-message p{white-space:pre-wrap}';
  document.head.append(style);
  style.textContent += `
    #askbox .discussion-tools{flex-shrink:0;align-items:center;padding-bottom:10px;border-bottom:1px solid var(--line)}
    #askbox .discussion-tools>[data-history]{min-width:0;flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #askbox .discussion-message{display:flex;flex-direction:column;gap:14px;border:0;padding:14px 0}
    #askbox .discussion-bubble{min-width:0;max-width:calc(100% - 28px);box-sizing:border-box;overflow-wrap:anywhere;color:var(--ink)}
    #askbox .discussion-user{align-self:flex-end;margin-left:28px;padding:10px 12px;border-radius:12px;background:var(--bg)}
    #askbox .discussion-assistant{align-self:flex-start;margin-right:28px;width:calc(100% - 28px)}
    #askbox .discussion-bubble>small{display:block;color:var(--muted);font-size:11px;margin-bottom:6px}
    #askbox .discussion-content{white-space:pre-wrap;line-height:1.7}
    #askbox .discussion-content pre{max-width:100%;overflow:auto;white-space:pre}
    #askbox #ask-scope{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;padding:6px 0}
    #askbox #ask-scope:empty{display:none}
    #askbox #askq{box-sizing:border-box;min-height:76px;resize:vertical;border-color:var(--line);background:var(--paper);color:var(--ink)}
    #askbox #askrow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:6px}
    #askbox #askrow .s1-voice-inline-bar{order:0;margin:0;flex:0 1 auto}
    #askbox #askgo{order:2;margin-left:auto}
    #askbox #askrow>button:not(#askgo){order:3}
    #askbox #askhint{order:4;flex-basis:100%;font-size:12px;color:var(--muted)}
    #askbox #askhint:empty{display:none}
    #discussion-attachments{order:2;display:flex;flex-wrap:wrap;gap:8px;flex-shrink:0}
    #askbox figure{margin:6px 0;max-width:100%}
    #askbox figure img{max-width:100%;max-height:180px;object-fit:contain;display:block}
    #discussion-attachments figure{max-width:130px}
    #askbox #askrow>input[type=file]{display:none}
  `;
})();
