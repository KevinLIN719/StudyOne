'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');
const read = name => fs.readFileSync(name, 'utf8');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const tick = async () => { for (let i=0;i<40;i++) await Promise.resolve(); };

// Small DOM with real text nodes. Deliberately reject innerHTML so model text
// cannot pass these tests by quietly becoming markup.
class Node {
  constructor(tag = '', value = '') { this.localName=tag; this.nodeValue=value; this.children=[]; this.dataset={}; this.style={}; this.attrs={}; this.handlers={}; this.value=''; this.hidden=false; this.scrollTop=0; this.scrollHeight=1000; this.clientHeight=200; }
  get parentElement() { return this.parent?.localName ? this.parent : null; }
  get textContent() { return this.localName ? this.children.map(c=>c.textContent).join('') : this.nodeValue; }
  set textContent(s) { this.replaceChildren(); if (s !== '') this.append(String(s ?? '')); }
  set innerHTML(_) { throw Error('HTML injection sink'); }
  append(...nodes) { for (let n of nodes) { if (typeof n !== 'object') n=new Node('', String(n)); if(n.localName==='#fragment'){ this.append(...[...n.children]); continue; } n.remove(); this.children.push(n); n.parent=this; } }
  appendChild(n) { this.append(n); return n; }
  prepend(n) { this.append(n); this.children.unshift(this.children.pop()); }
  remove() { if(this.parent){ this.parent.children.splice(this.parent.children.indexOf(this),1); this.parent=null; } }
  replaceChildren(...nodes) { for(const n of [...this.children])n.remove(); this.append(...nodes); }
  replaceWith(n) { const p=this.parent, i=p.children.indexOf(this); this.remove(); const nodes=n.localName==='#fragment'?[...n.children]:[n]; for(const node of nodes){node.remove();node.parent=p;} p.children.splice(i,0,...nodes); }
  before(...nodes) { const p=this.parent, i=p.children.indexOf(this); for(const n of nodes)n.remove(); p.children.splice(i,0,...nodes); for(const n of nodes)n.parent=p; }
  after(n) { const p=this.parent, i=p.children.indexOf(this); n.remove();p.children.splice(i+1,0,n);n.parent=p; }
  setAttribute(k,v) { this.attrs[k]=v; }
  removeAttribute(k) { delete this.attrs[k]; }
  matches(s) { const m=s.match(/^([\w-]+)?(?:\.([\w-]+))?(?:\[([^=\]]+)(?:="([^"]*)")?\])?$/); return !!m && (!m[1]||this.localName===m[1]) && (!m[2]||(this.className||'').split(' ').includes(m[2])) && (!m[3]||Object.hasOwn(this.attrs,m[3])); }
  closest(s) { for(let n=this;n;n=n.parent)if(s.split(',').some(v=>n.matches(v)))return n; return null; }
  querySelectorAll(s) { return this.children.flatMap(n=>[...(s.split(',').some(v=>n.matches(v))?[n]:[]),...n.querySelectorAll(s)]); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  addEventListener(k,f) { (this.handlers[k] ||= []).push(f); }
  dispatchEvent(e) { for(const f of this.handlers[e.type]||[])f(e); return true; }
  click() { if(this.disabled)return; const e={type:'click',stopImmediatePropagation(){},preventDefault(){}}; this.dispatchEvent(e); return this.onclick?.(e); }
  focus() {} scrollIntoView() { this.scrolled=true; }
  getContext() { return {drawImage(){}}; }
  toDataURL() { return 'data:image/png;base64,YQ=='; }
}
const record = (id='r') => ({id,q:'question',a:'**answer** [#0]',citation_version:1,sources:[{idx:0,page:3,text:'source quote'}],images:[]});
function harness(route = () => ({sessions:[]})) {
  const body=new Node('body'), head=new Node('head');
  const els=Object.fromEntries(['askbox','askhist','askq','askgo','askhint','ask-scope'].map(k=>[k,new Node('div')]));
  const paneBody=new Node('div');paneBody.className='body'; els.askbox.append(paneBody); body.append(els.askbox);
  for(const [k,n]of Object.entries(els))if(k!=='askbox')paneBody.append(n);
  const doc={body,head,createElement:t=>new Node(t),createTextNode:s=>new Node('',s),createDocumentFragment:()=>new Node('#fragment'),querySelector:s=>els[s.slice(1)] || null,
    createTreeWalker(root) { const nodes=[];const walk=n=>{for(const c of n.children){if(!c.localName)nodes.push(c);else walk(c);}};walk(root);let i=0;return {nextNode:()=>nodes[i++]||null}; }};
  const requests=[], events=[], fileReaders=[], jumps=[], math=[]; let uuid=0;
  const state={path:'a.pdf',annoToken:1,paras:[{page:3,text:'source quote extended'}],sel:0,askReviews:{}};
  state.doc={getPage:async()=>({getViewport:()=>({width:100,height:100}),render:()=>({promise:Promise.resolve()})})};
  const storage=new Map();
  const ctx={document:doc,state,console,NodeFilter:{SHOW_TEXT:4},TextDecoder,TextEncoder,Uint8Array,AbortController,
    Event:class {constructor(type){this.type=type;}},CustomEvent:class {constructor(type,o){this.type=type;this.detail=o.detail;}},
    window:{dispatchEvent:e=>events.push(e)},location:{pathname:'/reader.html'},crypto:{randomUUID:()=>String(++uuid).padStart(32,'0')},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    FileReader:class {constructor(){fileReaders.push(this);}readAsDataURL(){}},
    renderAsks(){els.askhist.replaceChildren();},updateAskScope(){},showTab(){},clearParagraphSelection(){state.sel=-1;},revealPara:i=>jumps.push(i),
    renderInlineMath:root=>math.push(root.textContent),renderReadingMath:(root,tex)=>{root.textContent=tex;root.dataset.readingMath='';},confirm:()=>true,prompt:()=>null,
    fetch:async(url,opts)=>{const request={url,body:JSON.parse(opts.body),signal:opts.signal};requests.push(request);const data=await route(request);return data?.body?data:{ok:!data?.error,json:async()=>data};}};
  vm.createContext(ctx);
  const editor=read('web/reading-editor.js');vm.runInContext(editor.slice(editor.indexOf('function renderNoteMarkup('),editor.indexOf('function notifyEntriesChanged(')),ctx);
  vm.runInContext(read('web/ask-evidence.js'),ctx);
  vm.runInContext(read('web/reader-discussion.js'),ctx);
  const buttons=(label)=>body.querySelectorAll('button').filter(n=>n.textContent===label);
  return {ctx,state,els,body,requests,events,fileReaders,jumps,math,buttons,
    type(value){els.askq.value=value;els.askq.dispatchEvent({type:'input'});},
    async open(p='a.pdf'){state.path=p;state.annoToken++;return ctx.renderAsks();},
    async choose(title){await buttons(title)[0].click();await tick();},
    async attach(){await ctx.discussFigureRegion({page:3,bounds:[0,0,1,1]});},
    async send(){els.askgo.click();await tick();}};
}
function stream() { const pending=[];return {response:{ok:true,body:{getReader:()=>({read:()=>{const d=deferred();pending.push(d);return d.promise;},cancel:async()=>{}})}},async emit(event,done=false){assert.ok(pending.length,'stream is reading');pending.shift().resolve({done,value:new TextEncoder().encode(event===null?'':JSON.stringify(event)+'\n')});await tick();}}; }

test('Chinese labels, scope numbering, preview never sends; text follow-up sends only new attachments',async()=>{
  const s=stream(); const h=harness(r=>r.body.action==='send'?s.response:{sessions:[{id:'old',title:'Backend title',messages:[{...record(),images:[{url:'data:image/png;base64,YQ=='}],uses_image:true}]}]});
  await h.open();assert.equal(h.els.askgo.textContent,'发送');h.ctx.updateAskScope();assert.match(h.els['ask-scope'].textContent,/第 1 段/);
  await h.choose('Backend title');await h.attach();assert.equal(h.requests.filter(r=>r.body.action==='send').length,0);
  assert.match(h.body.textContent,/本轮新附图：1 张/);await h.buttons('移除')[0].click();h.type('text follow-up');await h.send();
  const req=h.requests.find(r=>r.body.action==='send');assert.ok(req);assert.equal(req.body.images.length,0);assert.equal(req.body.session_id,'old');
});

test('drafts/images isolated across sessions, fresh discussion and documents; late FileReader ignored',async()=>{
  const h=harness(()=>({sessions:[{id:'s1',title:'One',messages:[]},{id:'s2',title:'Two',messages:[]}]}));
  await h.open();await h.choose('One');h.type('one draft');await h.attach();
  h.els.askq.dispatchEvent({type:'paste',clipboardData:{files:[{type:'image/png',size:1,name:'late'}]},preventDefault(){}});
  await h.choose('Two');assert.equal(h.els.askq.value,'');h.type('two draft');
  h.fileReaders[0].result='data:image/png;base64,Yg==';h.fileReaders[0].onload();await tick();assert.match(h.body.textContent,/本轮未附新图/);
  await h.choose('One');assert.equal(h.els.askq.value,'one draft');assert.match(h.body.textContent,/本轮新附图：1 张/);
  await h.open('b.pdf');assert.equal(h.els.askq.value,'');await h.open('a.pdf');assert.equal(h.els.askq.value,'one draft');
  await h.buttons('新讨论')[0].click();assert.equal(h.els.askq.value,'');h.type('new draft');await h.buttons('新讨论')[0].click();assert.equal(h.els.askq.value,'');assert.match(h.body.textContent,/本轮未附新图/);
});

test('stale list and stream cannot replace a newer document/session or unlock its send',async()=>{
  const oldList=deferred(), first=stream(), second=stream();let sends=0;
  const h=harness(r=>r.body.action==='send'?(++sends===1?first:second).response:r.body.path==='a.pdf'?oldList.promise:{sessions:[]});
  const loading=h.open();await tick();await h.open('b.pdf');oldList.resolve({sessions:[{id:'bad',title:'STALE',messages:[]}]});await loading;assert.ok(!h.body.textContent.includes('STALE'));
  h.type('first');await h.send();await h.buttons('新讨论')[0].click();h.type('second');await h.send();
  await first.emit({delta:'WRONG SESSION'});assert.ok(!h.body.textContent.includes('WRONG SESSION'));assert.equal(h.els.askgo.disabled,true);
  await second.emit({delta:'correct session'});assert.ok(h.body.textContent.includes('correct session'));
});

test('review immediately shows complete evidence and survives session/document switches',async()=>{
  const r=record(), check={id:'check',ask_id:r.id,answer:r.a,sources:r.sources,items:[{claim:'answer',status:'支持',reason:'full reason',quote:'source quote',idx:0}],meta:{model:'model'}};
  const h=harness(req=>req.url==='/api/ask-check'?{review:check}:{sessions:[{id:'s',title:'One',messages:[r]},{id:'t',title:'Two',messages:[]}]});
  await h.open();await h.choose('One');await h.buttons('核对原文')[1].click();await tick();
  assert.equal(h.state.askReviews.check.reason,undefined);assert.equal(h.state.askReviews.check.items[0].reason,'full reason');
  for(const value of ['full reason','source quote','第 3 页 · 第 1 段 · 核对原文'])assert.ok(h.els.askhist.textContent.includes(value));
  assert.ok(h.els.askhist.querySelectorAll('details.claim-evidence').every(d=>d.open));
  await h.choose('Two');await h.choose('One');assert.ok(h.els.askhist.textContent.includes('full reason'));
  await h.open('b.pdf');h.state.askReviews={};await h.open('a.pdf');assert.ok(h.els.askhist.textContent.includes('full reason'));
});

test('stream autoscroll follows send/bottom, otherwise shows latest affordance; completion/delete emit scoped events and backend titles',async()=>{
  const s=stream();let sessions=[];const h=harness(req=>req.body.action==='send'?s.response:req.body.action==='delete'?(sessions=[],{}):{sessions});
  await h.open();h.type('question');await h.send();assert.equal(h.els.askhist.scrollTop,1000);
  h.els.askhist.scrollTop=0;await s.emit({delta:'**partial** <img onerror=evil()> [bad](javascript:evil()) $x'});
  assert.equal(h.els.askhist.scrollTop,0);const latest=h.buttons('查看最新消息 ↓')[0];assert.equal(latest.hidden,false);latest.click();assert.equal(h.els.askhist.scrollTop,1000);
  h.els.askhist.scrollTop=750;await s.emit({delta:'$'});assert.equal(h.els.askhist.scrollTop,1000);
  const req=h.requests.find(r=>r.body.action==='send'), r={...record(),discussion_title:'Backend generated title'};
  sessions=[{id:req.body.session_id,title:r.discussion_title,messages:[r]}];await s.emit({record:r});await s.emit(null,true);
  assert.equal(h.events.length,1);assert.equal(h.events[0].type,'s1:discussion-changed');assert.equal(h.events[0].detail.paperId,'a.pdf');assert.equal(h.events[0].detail.sessionId,req.body.session_id);
  assert.ok(h.body.textContent.includes('Backend generated title'));await h.buttons('删除')[0].click();await tick();assert.equal(h.events.length,2);assert.equal(h.state.asks.length,0);
});

test('actual shared Markdown renders answers, safe partials, math and 1-based clickable citations',async()=>{
  const h=harness();const root=new Node('div');
  for(const value of ['**bold**\n- list\n`code`\n$$\nx^2\n$$','<script>evil()</script> [bad](javascript:evil())','```js\n<img onerror=evil()>','$$\n\\href{javascript:evil()}{x}']){
    h.ctx.renderDiscussionMarkup(root,value);assert.equal(root.querySelectorAll('script,img,a').length,0);
  }
  const r={...record(),a:'**bold** $x$ [#0]\n`#0`'};h.ctx.renderAskAnswer(root,r);
  assert.equal(root.querySelector('strong').textContent,'bold');assert.ok(h.math.some(t=>t.includes('$x$')));
  assert.equal(root.querySelectorAll('.cite').length,1);assert.equal(root.querySelector('.cite').textContent,'第 1 段');root.querySelector('.cite').click();assert.equal(h.jumps[0],0);
});

test('catalogue view and saved figure target never invoke discussion or model APIs',()=>{
  const calls=[], elements=new Map();const $=s=>{if(!elements.has(s))elements.set(s,new Node('div'));return elements.get(s);};
  const ctx={state:{paras:[],sizes:{},sel:-1},$,readingByRegion:()=>false,clearFigure(){},collectFigureContext:()=>({}),locateFigureRecord:r=>calls.push(['locate',r]),showTab:t=>calls.push(['tab',t]),discussFigureRegion:()=>{throw Error('view submitted AI');},figureSelection:null};
  vm.createContext(ctx);let src=read('web/figure-catalogue.js');vm.runInContext(src.slice(src.indexOf('function chooseCatalogueRegion('),src.indexOf('function appendCatalogueLinks(')),ctx);
  ctx.chooseCatalogueRegion({id:'fig',label:'Figure'}, {page:1,bounds:[0,0,1,1]});assert.equal(calls[0][0],'locate');assert.equal($('#figure-explain').hidden,false);
  const wrap=new Node('div');Object.assign(ctx,{document:{createElement:t=>new Node(t)},figureRecords:[{id:'saved',page:1,title:'Saved answer',bounds:[0,0,1,1]}],figureMode:false,placeFigureBox(){},openFigureRecord:id=>calls.push(['existing',id])});
  src=read('web/figure.js');vm.runInContext(src.slice(src.indexOf('function paintFigureRecordTargets(')),ctx);ctx.paintFigureRecordTargets(wrap,1);wrap.children[0].click();assert.deepEqual(calls.at(-1),['existing','saved']);
});
