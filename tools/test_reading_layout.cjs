const assert=require('node:assert/strict');
const core=require('../web/reading-layout-core.js');
const [standard,quick,detail]=core.presets.map(core.clean);
const ids=Object.keys(core.names);
assert.deepEqual(core.decode(null),{current:standard,saved:[]});
assert.throws(()=>core.decode('{'),SyntaxError);
assert.deepEqual(core.clean({left:['legacy'],right:[]}),standard);
assert.deepEqual(core.clean({left:['ask','ask','bad'],right:['ask','figure'],off:['rerun','bad','rerun'],width:[0,1e5]}),
  {left:['ask'],right:['figure'],off:['rerun'],width:[300,520],appearance:core.appearance()});
assert.deepEqual(core.decode(JSON.stringify({current:detail,saved:[{name:' a ',layout:quick},{name:'a'},null,{}]})),
  {current:detail,saved:[{name:'a',layout:quick}]});
assert.deepEqual(core.groups(detail,true).right,[...detail.right,...detail.left]);
assert.deepEqual(core.expand(detail,null,{left:'route',right:'ask'},'notes'),{left:'notes',right:'ask'});
assert.deepEqual(core.expand(detail,null,{left:'route',right:'ask'},'sum'),{left:'route',right:'sum'});
const leftOnly=core.clean({left:['notes'],right:[]});
assert.equal(core.groups(leftOnly,false).primary,'left');
assert.deepEqual(core.groups(leftOnly,false,'ask').left,['notes','ask']);
assert.deepEqual(core.expand(leftOnly,'ask',null,'ask'),{left:'ask',right:undefined});
assert.deepEqual(core.groups(leftOnly,true,'ask').right,['notes','ask']);
assert.deepEqual(core.move(detail,'route','left','notes').left,['route','notes']);
assert.deepEqual(core.move(detail,'notes','left').left,['route','notes']);
assert.deepEqual(core.move(detail,'ask','left','route').left,['notes','ask','route']);
assert.deepEqual(core.move(detail,'ask','bogus'),detail);
assert.deepEqual(core.move(detail,'ask','hidden').right,['para','figure','sum']);
const none=ids.reduce((state,id)=>core.move(state,id,'hidden'),standard);
assert.deepEqual(core.hidden(none),ids);
assert.deepEqual(core.groups(none,false,'sum').right,['sum']);
assert.deepEqual(core.decode(JSON.stringify({current:none})).current,none);
for(const preset of core.presets){
  const source=core.clean(preset);
  for(const id of ids)for(const side of ['left','right','hidden'])for(const before of [null,...ids]){
    const next=core.move(source,id,side,before);
    assert.deepEqual([...next.left,...next.right,...core.hidden(next)].sort(),[...ids].sort());
    assert.deepEqual(core.clean(next),next);
    assert.deepEqual(source,core.clean(preset));
  }
}
console.log('PASS workspace layout presets, normalization, move invariants, persistence and folded tabs');

// Older current and favorite layouts must preserve the companion hidden preference.
const legacy=core.decode(JSON.stringify({
  current:{...detail,off:['kanshan','rerun']},
  saved:[{name:'legacy favorite',layout:{...quick,off:['zhihu','kanshan','companion','unknown']}}]
}));
assert.deepEqual(legacy.current.off,['companion','rerun']);
assert.deepEqual(legacy.saved[0].layout.off,['zhihu','companion']);
assert.deepEqual(core.decode(JSON.stringify(legacy)),legacy,'normalized persistence remains stable');
assert.deepEqual(core.clean({...standard,off:['companion']}).off,['companion']);
assert.deepEqual(core.clean({...standard,off:[]}).off,[],'visible companion stays visible');
assert.deepEqual(core.clean({...standard,off:'kanshan'}).off,[],'invalid legacy shape is ignored');
for(const preset of [core.presets[1],core.presets[3]]){
  assert(core.clean(preset).off.includes('companion'),'companion stays hidden in quick/experiment presets');
}
console.log('PASS legacy current/favorite companion visibility and normalized persistence');
