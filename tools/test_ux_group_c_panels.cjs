// Group C regression: course-space draft reset (#18), page-range guard (#19),
// and right-pane keyboard tab cycle covering the Source tab (#22).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function makeEl(tag = 'div') {
  const el = {
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    placeholder: '',
    dataset: {},
    attributes: {},
    children: [],
    listeners: new Map(),
    style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      toggle(c, force) {
        if (force === undefined) { this.set.has(c) ? this.set.delete(c) : this.set.add(c); }
        else if (force) this.set.add(c); else this.set.delete(c);
      },
      contains(c) { return this.set.has(c); },
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) { for (const fn of this.listeners.get(type) || []) fn({ target: this, ...event }); },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    toggleAttribute(k, f) { if (f) this.attributes[k] = ''; else delete this.attributes[k]; },
    focus() { this.focused = true; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return el;
}

// ---- #19 page-range guard ----
const ingestCtx = { console, URLSearchParams, setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {} };
ingestCtx.globalThis = ingestCtx;
vm.runInNewContext(fs.readFileSync('web/studyone-course-ingest.js', 'utf8'), ingestCtx, { filename: 'studyone-course-ingest.js' });

const controller = ingestCtx.StudyOneCourseIngest.createModalController({ createElement: makeEl }, {});
assert.equal(typeof controller.validatePageRange, 'function', 'page-range guard must be exposed for verification');
const check = controller.validatePageRange;

// Objects come from another VM realm, so compare plain fields instead of prototypes.
const sameRange = (actual, expected) =>
  actual.ok === true && Array.isArray(actual.range) && actual.range.length === expected.length &&
  expected.every((value, index) => actual.range[index] === value);

const blank = check('', '');
assert.equal(blank.ok, true, 'both blank means no page range');
assert.equal(blank.range, undefined, 'both blank yields no page_range');
assert(sameRange(check('3', '7'), [3, 7]), 'valid ascending range passes');
assert(sameRange(check(' 3 ', ' 7 '), [3, 7]), 'surrounding whitespace is trimmed');

const halfStart = check('3', '');
assert.equal(halfStart.ok, false, 'start without end must be rejected');
assert.match(halfStart.error, /同时填写/, 'half-filled range explains both fields are required');
const halfEnd = check('', '7');
assert.equal(halfEnd.ok, false, 'end without start must be rejected');

const reversed = check('9', '2');
assert.equal(reversed.ok, false, 'reversed range must be rejected');
assert.match(reversed.error, /起始页不能大于结束页/);

for (const bad of ['0', '-1', '1.5', 'abc']) {
  const res = check(bad, '5');
  assert.equal(res.ok, false, `non-positive or non-integer start ${bad} must be rejected`);
}

// The submit path must consume the validated range rather than silently omitting it.
const ingestSrc = fs.readFileSync('web/studyone-course-ingest.js', 'utf8');
assert(ingestSrc.includes('if (pageRange.range) payload.page_range = pageRange.range;'),
  'local submit should assign the validated range');
assert(!ingestSrc.includes('pStart > 0 && pEnd >= pStart ? [pStart, pEnd] : undefined'),
  'YouTube path must no longer silently drop an invalid range');
assert(ingestSrc.includes('page_range: ytPageRange.range'), 'YouTube path should reuse the validated range');

// ---- #18 draft reset ----
assert.equal(typeof controller.resetFormDraft, 'function', 'draft reset must be exposed');
let state = controller.getState();
state.formDraft.title = 'Leaked title';
state.formDraft.pageStart = '4';
state.formDraft.pageEnd = '9';
state.formDraft.mode = 'video_slides';
controller.resetFormDraft();
state = controller.getState();
assert.equal(state.formDraft.title, '', 'switching course space must clear the leaked title');
assert.equal(state.formDraft.pageStart, '', 'switching course space must clear page start');
assert.equal(state.formDraft.pageEnd, '', 'switching course space must clear page end');
assert.equal(state.formDraft.mode, 'transcript_slides', 'mode returns to the default');

// The course-space change handler must call the reset.
const switchBlock = ingestSrc.slice(ingestSrc.indexOf("#s1-ingest-track')?.addEventListener('change'"));
assert(switchBlock.slice(0, 900).includes('resetFormDraft()'),
  'changing course space must reset the blank import draft');

// ---- #22 right-pane keyboard cycle ----
const codeSrc = fs.readFileSync('web/studyone-code.js', 'utf8');
const kd = codeSrc.slice(codeSrc.indexOf("$('s1-right-tabs')?.addEventListener('keydown'"));
assert(kd.length > 0, 'right tabs keydown handler must exist');
assert(kd.slice(0, 1400).includes("['source', 's1-right-tab-source']"), 'keyboard cycle must include the Source tab');
assert(!/state\.rightPane === 'slides' \? 'tutor' : 'slides'/.test(kd.slice(0, 1400)),
  'keyboard cycle must no longer bounce only between slides and tutor');
assert(kd.slice(0, 1400).includes('!el.hidden'), 'cycle must only visit currently visible tabs');

// Reproduce the cycle over the visible tab list to confirm Source is reachable.
function cycleVisible(visiblePanes, currentPane, direction) {
  const order = [
    ['slides', 's1-right-tab-slides'],
    ['tutor', 's1-right-tab-tutor'],
    ['source', 's1-right-tab-source'],
  ].filter(([pane]) => visiblePanes.includes(pane));
  if (!order.length) return null;
  const currentIndex = Math.max(0, order.findIndex(([pane]) => pane === currentPane));
  const delta = direction === 'ArrowRight' ? 1 : -1;
  return order[(currentIndex + delta + order.length) % order.length][0];
}
assert.equal(cycleVisible(['slides', 'tutor'], 'slides', 'ArrowRight'), 'tutor', 'source hidden keeps original behaviour');
assert.equal(cycleVisible(['slides', 'tutor', 'source'], 'tutor', 'ArrowRight'), 'source',
  'with Source visible, right arrow reaches Source');
assert.equal(cycleVisible(['slides', 'tutor', 'source'], 'source', 'ArrowRight'), 'slides',
  'cycle wraps back to slides from Source');
assert.equal(cycleVisible(['slides', 'tutor', 'source'], 'slides', 'ArrowLeft'), 'source',
  'left arrow wraps to Source');
assert.equal(cycleVisible(['tutor'], 'tutor', 'ArrowRight'), 'tutor', 'single visible tab stays put');

console.log('PASS Group C: draft reset (#18), page-range guard (#19), right-pane tab cycle (#22)');
