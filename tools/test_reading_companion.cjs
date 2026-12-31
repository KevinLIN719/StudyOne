const fs = require('fs'), vm = require('vm'), assert = require('assert');
class Element {
  constructor() { this.style={}; this.events={}; this.children=[]; this.classList={add(){},remove(){}}; }
  append(...children) { this.children.push(...children); } appendChild(child) { this.children.push(child); } setAttribute() {} setPointerCapture() {} releasePointerCapture() {}
  hasPointerCapture() { return false; }
  addEventListener(name, fn) { this.events[name]=fn; }
}
const nodes = [], selections = [], drawer = {scrollIntoView(){}};
let hit = null;
const context = {
  document:{createElement(){ const node=new Element(); nodes.push(node); return node; }, head:new Element(),body:new Element(),addEventListener(){},elementsFromPoint(){return hit ? [hit] : [];}},
  pagesEl:{querySelectorAll(){return [];}},
  state:{doc:{},path:'paper',sel:0,paras:[{},{}]}, figureMode:false,
  select(idx){selections.push(idx);}, $(selector){return selector === '#panel' ? new Element() : drawer;}
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('web/reading-companion.js','utf8'),context);
const handle = nodes.find(node => node.id === 'companion-handle');
const event = (x,y) => ({button:0,pointerId:1,clientX:x,clientY:y});
handle.events.pointerdown(event(0,0));
hit={matches:()=>true,dataset:{i:'1'}};
handle.events.pointermove(event(50,50));
const pet=nodes.find(node=>node.id==='companion'), dock=nodes.find(node=>node.id==='companion-dock');
assert(dock.children.includes(pet));
assert.strictEqual(pet.style.transform,'translate(50px,50px)');
assert.strictEqual(dock.style.transform,undefined);
const css=nodes.find(node=>node.textContent?.includes('#companion-dock::before')).textContent;
assert(!css.includes('#companion::before'));
assert.strictEqual(selections.length,0);
handle.events.pointerup(event(50,50));
assert.deepStrictEqual(selections,[1]); assert.strictEqual(drawer.open,true);
handle.events.pointerdown(event(0,0)); hit=null;
handle.events.pointermove(event(40,40)); handle.events.pointerup(event(40,40));
assert.strictEqual(selections.length,1);
handle.events.pointerdown(event(0,0)); handle.events.pointercancel(); handle.events.pointerup(event(0,0));
assert.strictEqual(selections.length,1);
handle.onclick({detail:0}); assert.deepStrictEqual(selections,[1,0]);
context.figureMode=true; context.syncReadingCompanion();
assert.strictEqual(nodes.find(node=>node.id==='companion').hidden,true);
assert.strictEqual(dock.hidden,true);
context.figureMode=false; context.syncReadingCompanion();
assert.strictEqual(dock.hidden,false);
assert.strictEqual(pet.style.transform,'');
console.log('PASS drag preview makes no request; drop selects once; blank/cancel ignored; keyboard entry; figure mode hides pet');

// Execute the production sidebar against the same companion runtime. Collapse must
// cancel an in-flight drag, and expanding must leave the keyboard entry usable.
const classes=new Set();
context.document.body.classList={contains:name=>classes.has(name),toggle(name,on){
  if(on)classes.add(name);else classes.delete(name);
}};
context.document.documentElement={clientWidth:1440};
const panel=new Element();
panel.getBoundingClientRect=()=>({left:980});
context.document.getElementById=id=>id==='panel'?panel:null;
context.window={addEventListener(){}};
context.ResizeObserver=class {observe(){}};
let closed=0,restored=0;
context.closeReadAlong=()=>closed++;
context.preserveReaderCenter=()=>()=>restored++;
const createElement=context.document.createElement;
context.document.createElement=()=>{
  const el=createElement();
  el.style.setProperty=(key,value)=>{el.style[key]=value;};
  el.focus=()=>{};
  return el;
};
vm.runInContext(fs.readFileSync('web/sidebar.js','utf8'),context);
handle.events.pointerdown(event(0,0));
handle.events.pointermove(event(40,40));
context.setSidebarCollapsed(true);
assert.equal(panel.hidden,true);
assert.equal(classes.has('sidebar-collapsed'),true);
assert.equal(pet.style.transform,'');
const before=selections.length;
handle.events.pointerup(event(40,40));
assert.equal(selections.length,before,'collapsed drag must not select a paragraph');
context.setSidebarCollapsed(false);
assert.equal(panel.hidden,false);
assert.equal(closed,1);
assert.equal(restored,2);
handle.onclick({detail:0});
assert.equal(selections.length,before+1);
console.log('PASS production sidebar collapse/expand cancels drag and preserves keyboard entry');
