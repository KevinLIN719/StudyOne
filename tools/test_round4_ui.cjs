'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
class El {
  constructor(tag='div'){this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.hidden=false;this.open=false;this.textContent='';this.listeners={};this.classList={toggle(){},add(){},remove(){}};}
  append(...xs){for(const x of xs){x.parent=this;this.children.push(x);}}
  appendChild(x){this.append(x);return x;}
  replaceChildren(...xs){this.children=[];this.append(...xs);}
  set innerHTML(v){this.children=[];this._html=v;} get innerHTML(){return this._html || '';}
  setAttribute(k,v){this[k]=v;} removeAttribute(k){delete this[k];}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
  addEventListener(k,fn){this.listeners[k]=fn;}
  querySelectorAll(){return [];}
}
const makeDoc = ids => {const map=new Map(ids.map(k=>[k,new El()]));return {map,createElement:t=>new El(t),getElementById:k=>map.get(k)||null};};
const run = (file,ctx)=>vm.runInNewContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
(async()=>{
  const doc=makeDoc(['s1-continue','s1-hero-copy']);
  const home={};run('web/studyone-home.js',home);
  const h=home.StudyOneHome;
  const payload={workspace:'books',href:'/books?doc=a',title:'<img onerror=alert(1)>',updated_at:Date.now()/1000};
  h.renderSummary(doc,{continue_learning:payload});
  assert.equal(doc.map.get('s1-continue').hidden,false);
  assert.equal(doc.map.get('s1-hero-copy').hidden,true);
  assert.equal(doc.map.get('s1-continue').children[1].textContent,payload.title);
  assert(!doc.map.get('s1-continue').children.some(n=>n.tagName==='IMG'));
  for(const href of ['//evil.test','https://evil.test','/booksevil','/books/../evil','/books\\evil','/books\n?doc=a']){
    h.renderSummary(doc,{continue_learning:{...payload,href}});
    assert.equal(doc.map.get('s1-continue').hidden,true,href);
  }
  h.renderSummary(doc,null);assert.equal(doc.map.get('s1-hero-copy').hidden,false);

  const homeDoc=makeDoc(['s1-continue','s1-hero-copy','s1-home-status',...['books','literature','code'].flatMap(id=>['s1-metrics-'+id,'s1-recent-'+id])]);
  h.renderSummary(homeDoc,{continue_learning:payload,workspaces:{books:{doc_count:1,recent:[{href:payload.href,name:'Only book'}]}}});
  assert(homeDoc.map.get('s1-recent-books').innerHTML.includes('上方续学条'));
  assert(!homeDoc.map.get('s1-recent-books').innerHTML.includes('导入 PDF'));
  home.fetch=async()=>{throw new Error('private backend exception');};
  await h.refresh(homeDoc);
  assert(!homeDoc.map.get('s1-home-status').textContent.includes('private backend exception'));
  assert(homeDoc.map.get('s1-home-status').textContent.includes('服务已启动'));
  home.fetch=async()=>({ok:false,status:500,json:async()=>({error:'private HTTP error'})});
  await h.refresh(homeDoc);
  assert(!homeDoc.map.get('s1-home-status').textContent.includes('private HTTP error'));

  const codeDoc=makeDoc(['s1-resume-drawer','s1-resume-list','s1-resume-count','s1-resume-hint']);
  let queue={items:[],errors:[]}, calls=[], callbacks;
  const code={URLSearchParams,console,StudyOneCourseIngest:{createModalController:(_,cb)=>{callbacks=cb;return {}; }},fetch:async url=>{calls.push(url);return {ok:true,json:async()=>queue};}};
  run('web/studyone-code.js',code);
  const controller=code.StudyOneCode.createController(codeDoc);
  await controller.refreshResumeQueue();assert.equal(codeDoc.map.get('s1-resume-drawer').hidden,true);
  const row=(status,lec)=>({status,track_id:'cs1',lec_id:lec,href:`/learn?track=cs1&lecture=${lec}`});
  queue={items:[row('failed','l1'),row('draft_ready','l2'),{...row('failed','l3'),href:'//evil.test'}],errors:[{}]};
  await controller.refreshResumeQueue();
  const rows=codeDoc.map.get('s1-resume-list').children;
  assert.equal(rows.length,2);assert.equal(rows[0].dataset.status,'draft_ready');
  assert.equal(rows[0].children.at(-1).textContent,'检查并发布');
  assert(calls.every(url=>url==='/api/workspaces/code/resume-queue'));
  callbacks.onQueueState({visible:true,active:false});assert.equal(codeDoc.map.get('s1-resume-drawer').hidden,true);
  callbacks.onQueueState({visible:false,active:false});for(let i=0;i<20;i++) await Promise.resolve();
  assert.equal(codeDoc.map.get('s1-resume-drawer').hidden,false);

  const reviewDoc=makeDoc(['review-drawer','review-list','review-count','review-hint','review-title']);
  const sha='a'.repeat(64), other='b'.repeat(64);
  let review={items:[],errors:[]}, gate=null, jumps=[];
  const reader={document:reviewDoc,state:{sha,path:'a.pdf',annoToken:1,doc:{}},StudyOneWorkspace:{workspace:'literature'},gotoPage:p=>jumps.push(p),fetch:async()=>gate?gate.promise:{ok:true,json:async()=>review}};
  run('web/reading-review.js',reader);
  await reader.ReadingReview.refresh();assert.equal(reviewDoc.map.get('review-drawer').hidden,true);
  review={items:[...Array.from({length:10},(_,i)=>({doc_id:sha,page:i+1,text:'<img onerror=x>',status:'不支持',source_text:'source'})),{doc_id:other,href:`/literature?doc=${other}`,text:'other'}],errors:[{}]};
  await reader.ReadingReview.refresh();
  assert.equal(reviewDoc.map.get('review-count').textContent,'10');
  assert.equal(reviewDoc.map.get('review-list').children.filter(n=>n.className==='review-item').length,8);
  const first=reviewDoc.map.get('review-list').children[0];first.children[0].onclick();assert.deepEqual(jumps,[1]);
  const more=reviewDoc.map.get('review-list').children.find(n=>n.className==='review-more');more.onclick();
  assert.equal(reviewDoc.map.get('review-list').children.filter(n=>n.className==='review-item').length,10);
  assert(reviewDoc.map.get('review-hint').textContent.includes('1'));
  const old=deferred();gate=old;const pending=reader.ReadingReview.refresh();
  reader.state.sha=other;reader.ReadingReview.reset();
  old.resolve({ok:true,json:async()=>review});await pending;
  assert.equal(reviewDoc.map.get('review-drawer').hidden,true);
  first.children[0].onclick();assert.deepEqual(jumps,[1],'old jump cannot operate on a different document');
  gate=null;reader.state.sha=sha;reader.StudyOneWorkspace.workspace='books';
  review={items:[{doc_id:sha,page:1,kind:'note',text:'笔记正文'},{doc_id:sha,page:2,kind:'highlight',text:'高亮正文'},{doc_id:sha,page:3,kind:'bookmark',text:'书签正文',question:'为何使用左乘？'}],errors:[]};
  await reader.ReadingReview.refresh();
  const bookRows=reviewDoc.map.get('review-list').children;
  assert.equal(bookRows[0].children.filter(n=>n.tagName==='DETAILS').length,0);
  assert.equal(bookRows[1].children.filter(n=>n.tagName==='DETAILS').length,0);
  assert(bookRows[0].children.some(n=>n.className==='review-kind'&&n.textContent==='笔记'));
  assert(bookRows[2].children.find(n=>n.tagName==='DETAILS').children.some(n=>n.textContent.includes('为何使用左乘')));
  const longTitle='完整标题'.repeat(30), longError='完整错误说明'.repeat(30);
  controller.state.currentTrack='cs1';controller.state.skillGraph={nodes:[{lec_id:'l2',title:longTitle}]};
  queue={items:[{...row('draft_ready','l2'),error_summary:longError}],errors:[]};
  await controller.refreshResumeQueue();
  const longRow=codeDoc.map.get('s1-resume-list').children[0];
  const full=longRow.children.find(n=>n.className==='s1-resume-details').children.find(n=>n.className==='s1-resume-full');
  assert(full.children.some(n=>n.textContent===longTitle));
  assert(full.children.some(n=>n.textContent===longError));
  reader.StudyOneWorkspace.workspace='literature';review={items:[{doc_id:sha,page:1,text:'主张',status:'pending'}],errors:[]};
  await reader.ReadingReview.refresh();
  assert(reviewDoc.map.get('review-list').children[0].children.some(n=>n.className==='review-status'&&n.textContent==='待核查'));
  review={items:[{doc_id:sha,page:1,text:longTitle,source_text:longTitle,status:'pending'}],errors:[]};
  await reader.ReadingReview.refresh();
  const detail=reviewDoc.map.get('review-list').children[0].children.find(n=>n.tagName==='DETAILS');
  assert.equal(detail.children.filter(n=>n.textContent===longTitle).length,1,'identical claim and source render only once in the expanded body');
  console.log('PASS R4 UI: empty states, safe hrefs/text, stable grouping, read-only actions, pagination and stale document isolation');
})().catch(e=>{console.error(e);process.exitCode=1;});
