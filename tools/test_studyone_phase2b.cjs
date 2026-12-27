const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// 1. Load studyone-player.js in isolated VM to test parseYouTubeId & createYouTubePlayer
const playerSrc = fs.readFileSync('web/studyone-player.js', 'utf8');
const ctx = {
  URL,
  console,
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
};
ctx.globalThis = ctx;
vm.runInNewContext(playerSrc, ctx);

const P = ctx.StudyOnePlayer;
assert.equal(typeof P.parseYouTubeId, 'function');
assert.equal(typeof P.createYouTubePlayer, 'function');
assert.equal(P.parseYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(P.parseYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
assert.equal(P.parseYouTubeId('https://evil.example.com/watch?v=dQw4w9WgXcQ'), '');

const yt = P.createPlayer('youtube', {});
assert.equal(yt.capabilities.platform, 'youtube');
assert.equal(yt.capabilities.canAutoPause, true);

const fakeHost = {
  innerHTML: '',
  querySelector: () => null,
};
yt.mount(fakeHost, { video_id: 'dQw4w9WgXcQ', title: 'Demo Lecture' });
assert(fakeHost.innerHTML.includes('youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'should mount nocookie iframe');
assert(fakeHost.innerHTML.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'should include external watch link');
yt.destroy();

// 2. Verify media stage, ingest modal, and D1 supplement link integration
const stageSrc = fs.readFileSync('web/studyone-media-stage.js', 'utf8');
assert(stageSrc.includes('createYouTubePlayer'), 'media stage should support YouTube player');

const ingestSrc = fs.readFileSync('web/studyone-course-ingest.js', 'utf8');
assert(ingestSrc.includes('value="youtube"') && ingestSrc.includes('/youtube/import'), 'ingest modal should support YouTube import');

const codeHtml = fs.readFileSync('web/code.html', 'utf8');
const codeJs = fs.readFileSync('web/studyone-code.js', 'utf8');
assert(codeHtml.includes('id="s1-yt-supplement-link"'), 'code.html should expose single discreet YouTube supplement link');
assert(codeHtml.includes('id="s1-yt-supplement-stage"'), 'code.html should expose supplement video container');
assert(codeJs.includes('/api/workspaces/code/youtube/supplement'), 'code.js should wire supplement video API');

console.log('PASS StudyOne Phase 2B (YouTubeIFramePlayer, ingest import, and supplement video toggle)');
