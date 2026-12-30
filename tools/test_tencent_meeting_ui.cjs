'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

const src = fs.readFileSync('web/studyone-course-ingest.js', 'utf8');

// Verify Tencent Meeting mode option, default D:\CityU save dir, adjustable input, selective scan, rename template & import endpoint
assert.ok(src.includes('<option value="tencent_meeting"'));
assert.ok(src.includes("saveDir: 'D:\\\\CityU'"));
assert.ok(src.includes('id="s1-tm-save-dir"'));
assert.ok(src.includes('id="s1-tm-url"'));
assert.ok(src.includes('id="s1-tm-open-btn"'));
assert.ok(src.includes('id="s1-tm-scan-btn"'));
assert.ok(src.includes('id="s1-tm-filter"'));
assert.ok(src.includes('id="s1-tm-rename-tpl"'));
assert.ok(src.includes('id="s1-tm-transcript-mode"'));
assert.ok(src.includes('/api/workspaces/code/tencent-meeting/status'));
assert.ok(src.includes('/api/workspaces/code/tencent-meeting/open'));
assert.ok(src.includes('/api/workspaces/code/tencent-meeting/scan'));
assert.ok(src.includes('/api/workspaces/code/tencent-meeting/close'));
assert.ok(src.includes('id="s1-tm-close-btn"'));
assert.ok(src.includes('id="s1-tm-direct-url"'));
assert.ok(src.includes('id="s1-tm-direct-title"'));
assert.ok(src.includes('direct_media_url'));
assert.ok(src.includes('video_view'));
assert.ok(src.includes('browserAvailable'));
assert.ok(src.includes('r.warning'));
assert.ok(src.includes('/tencent-meeting/import'));
assert.ok(src.includes('sanitizeTmFilename'));
assert.ok(src.includes('applyTmRenameTemplate'));

console.log('PASS Tencent Meeting ingest UI contract & default D:\\CityU storage checks');
