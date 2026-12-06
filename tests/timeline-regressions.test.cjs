const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { test } = require('node:test');

// Use the engine workspace's existing compiler; no new test dependency.
const ts = createRequire(require.resolve('../packages/engine/package.json'))('typescript');
const previousLoader = require.extensions['.ts'];
require.extensions['.ts'] = (mod, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  mod._compile(outputText, filename);
};
const { TimelineEngine } = require('../packages/engine/src/core/engine.ts');
const { commitActionChange } = require('../packages/timeline/src/components/edit_area/commit_action_change.ts');
if (previousLoader) require.extensions['.ts'] = previousLoader;
else delete require.extensions['.ts'];

const clip = (id, start, end, effectId = 'fx') => ({ id, start, end, effectId });
const track = (...actions) => ({ id: 'track', actions });

test('ending an edit can be vetoed without touching frozen input or emitting a change', () => {
  const original = Object.freeze(clip('clip', 0, 1));
  const row = Object.freeze({ ...track(original), actions: Object.freeze([original]) });
  const data = Object.freeze([row]);

  const accepted = commitActionChange(data, row.id, original.id, { start: 1, end: 2 }, (change) => {
    assert.deepEqual(change.action, clip('clip', 1, 2));
    assert.strictEqual(change.row.actions[0], change.action);
    return false;
  }, () => assert.fail('A vetoed edit must not publish'));

  assert.equal(accepted, false);
  assert.deepEqual(original, clip('clip', 0, 1));
});

test('accepted edits publish new references only for the changed row and clip', () => {
  const original = Object.freeze(clip('clip', 0, 1));
  const sibling = clip('sibling', 2, 3);
  const row = Object.freeze({ ...track(), actions: Object.freeze([original, sibling]) });
  const otherRow = { id: 'other', actions: [] };
  const data = Object.freeze([row, otherRow]);
  const calls = [];
  assert.equal(commitActionChange(data, row.id, original.id, { start: 0, end: 1.5 }, () => {
    calls.push('end');
  }, (next) => {
    calls.push('change');
    assert.notStrictEqual(next, data);
    assert.notStrictEqual(next[0], row);
    assert.notStrictEqual(next[0].actions, row.actions);
    assert.notStrictEqual(next[0].actions[0], original);
    assert.deepEqual(next[0].actions[0], clip('clip', 0, 1.5));
    assert.strictEqual(next[0].actions[1], sibling);
    assert.strictEqual(next[1], otherRow);
  }), true);
  assert.deepEqual(calls, ['end', 'change']);
  assert.deepEqual(original, clip('clip', 0, 1));
});

test('removing an active clip calls leave for the removed clip', () => {
  const engine = new TimelineEngine();
  const calls = [];
  engine.effects = { fx: { id: 'fx', source: { leave: ({ action }) => calls.push(action) } } };
  const original = clip('clip', 0, 3);
  engine.data = [track(original)];
  engine.data = [];
  assert.deepEqual(calls, [original]);
});

test('replacing an active clip with the same ID leaves the old effect before entering the new one', () => {
  const engine = new TimelineEngine();
  const calls = [];
  engine.effects = {
    old: { id: 'old', source: { leave: ({ action }) => calls.push(['leave', action]) } },
    new: { id: 'new', source: { enter: ({ action }) => calls.push(['enter', action]) } },
  };
  const original = clip('clip', 0, 3, 'old');
  const replacement = clip('clip', 0, 2, 'new');
  engine.data = [track(original)];
  engine.data = [track(replacement)];
  assert.deepEqual(calls, [['leave', original], ['enter', replacement]]);
});

test('forward frames do not revisit past clips, but backward seeks still restore them', (t) => {
  const scheduled = new Map();
  let frameId = 0;
  const originalRAF = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  t.after(() => {
    if (originalRAF === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRAF;
    if (originalCancel === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancel;
  });
  globalThis.requestAnimationFrame = (fn) => {
    scheduled.set(++frameId, fn);
    return frameId;
  };
  globalThis.cancelAnimationFrame = (id) => scheduled.delete(id);
  const frame = (time) => {
    const [id, fn] = scheduled.entries().next().value;
    scheduled.delete(id);
    fn(time);
  };

  const engine = new TimelineEngine();
  const calls = [];
  engine.effects = { fx: { id: 'fx', source: {
    leave: ({ action }) => calls.push(['leave', action.id]),
    enter: ({ action }) => calls.push(['enter', action.id]),
    update: ({ action }) => calls.push(['update', action.id]),
  } } };
  engine.data = [track(...Array.from({ length: 10000 }, (_, i) => clip(String(i), i / 100, (i + 1) / 100)))];
  engine.setTime(99.005);
  let lookups = 0;
  engine._actionMap = new Proxy(engine._actionMap, {
    get(target, id, receiver) {
      lookups++;
      return Reflect.get(target, id, receiver);
    },
  });
  engine.play({});
  frame(0);
  lookups = 0;
  calls.length = 0;
  frame(16);
  assert.deepEqual(calls, [['leave', '9900'], ['enter', '9902'], ['update', '9902']]);
  assert.ok(lookups < 25, `a forward frame performed ${lookups} clip lookups`);

  calls.length = 0;
  engine.setTime(1.005);
  assert.deepEqual(calls, [['leave', '9902'], ['enter', '100']]);
  calls.length = 0;
  frame(32);
  assert.deepEqual(calls, [['leave', '100'], ['enter', '102'], ['update', '102']]);
  engine.pause();
});
