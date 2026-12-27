const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const calls = [];
const ctx = { URLSearchParams, fetch: async (url, opts) => {
  calls.push({url, opts});
  return {ok:true, json:async()=>({tasks:[{task_id:'x',workspace:'code',track_id:'course-a'}]})};
}};
vm.runInNewContext(fs.readFileSync('web/studyone-shell.js','utf8'),ctx);
(async()=>{
  await ctx.StudyOneShell.fetchTasks('code', {activeOnly:true,offset:50});
  const url = new URL(calls[0].url,'http://local');
  assert.equal(url.searchParams.get('scope'),'all');
  assert.equal(url.searchParams.get('active'),'1');
  assert.equal(url.searchParams.get('workspace'),'code');
  assert.equal(url.searchParams.get('offset'),'50');
  await ctx.StudyOneShell.cancelTask('x','code','course-a');
  assert.equal(new URL(calls[1].url,'http://local').searchParams.get('track'),'course-a');
  await ctx.StudyOneShell.cancelTask('ignored','code','course-a',
    '/api/workspaces/code/tracks/course-a/lectures/lecture-a/cancel');
  assert.equal(calls[2].url,'/api/workspaces/code/tracks/course-a/lectures/lecture-a/cancel');
  console.log('PASS aggregate drawer scope, paging, active polling and fixed-track cancellation');
})().catch(e=>{console.error(e);process.exitCode=1;});
