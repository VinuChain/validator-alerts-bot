import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, formatDuration, renderMessages } from '../src/alerts.mjs';

const VC = 10n ** 18n;
const rules = { offlineThresholdSeconds: 1800, reminderSeconds: 86_400 };
const validator = (id, extra = {}) => ({
  id,
  status: 0,
  stake: 100n * VC,
  createdEpoch: 1,
  address: `0x${String(id).padStart(40, '0')}`,
  inSet: true,
  offlineSeconds: 0,
  ...extra,
});
const chain = (epoch, validators, extra = {}) => ({
  epoch,
  epochEndTime: epoch * 14_400,
  lastValidatorId: Math.max(...validators.map((v) => v.id)),
  deactivateAfterSeconds: 432_000,
  validators,
  ...extra,
});
const types = (result) => result.events.map((e) => `${e.type}:${e.validator.id}`);
const step = (state, c) => evaluate(state, c, rules);

test('first run reports only what is offline now', () => {
  const first = step(null, chain(10, [validator(1), validator(2, { offlineSeconds: 4000 }), validator(3, { status: 8, inSet: false })]));
  assert.deepEqual(types(first), ['down:2']);
});

test('down once, reminder after a day, then recovered', () => {
  let state = step(null, chain(1, [validator(1)])).state;
  const seen = [];
  for (let epoch = 2; epoch <= 9; epoch += 1) {
    const offlineSeconds = (epoch - 1) * 14_400;
    const result = step(state, chain(epoch, [validator(1, { offlineSeconds })]));
    seen.push(...result.events.map((e) => `${e.type}@${epoch}`));
    state = result.state;
  }
  assert.deepEqual(seen, ['down@2', 'stillDown@8']);
  const back = step(state, chain(10, [validator(1)]));
  assert.deepEqual(types(back), ['recovered:1']);
  assert.equal(back.events[0].wasOfflineSeconds, 8 * 14_400);
  assert.deepEqual(types(step(back.state, chain(11, [validator(1)]))), []);
});

test('the same or an older epoch changes nothing about who is offline', () => {
  const down = step(null, chain(5, [validator(1, { offlineSeconds: 4000 })])).state;
  for (const epoch of [5, 4]) {
    const result = step(down, chain(epoch, [validator(1)]));
    assert.deepEqual(types(result), []);
    assert.equal(result.state.lastEpoch, 5);
    assert.ok(result.state.down[1]);
  }
});

test('short downtime under the threshold is not reported', () => {
  assert.deepEqual(types(step(null, chain(5, [validator(1, { offlineSeconds: 1799 })]))), []);
});

test('a new validator is announced once, even between epochs', () => {
  const state = step(null, chain(5, [validator(1)])).state;
  const added = step(state, chain(5, [validator(1), validator(2, { inSet: false })]));
  assert.deepEqual(types(added), ['new:2']);
  assert.deepEqual(types(step(added.state, chain(6, [validator(1), validator(2)]))), []);
  // a lagging node that does not know validator 2 yet must not make it "new" again
  const lagging = step(added.state, chain(6, [validator(1)])).state;
  assert.deepEqual(types(step(lagging, chain(7, [validator(1), validator(2)]))), []);
});

test('deactivation is announced once and replaces offline tracking', () => {
  const state = step(null, chain(5, [validator(1), validator(2, { offlineSeconds: 4000 })])).state;
  const gone = step(state, chain(6, [validator(1), validator(2, { status: 8, inSet: false })]));
  assert.deepEqual(types(gone), ['deactivated:2']);
  assert.deepEqual(gone.state.down, {});
  // a lagging node still showing status 0 must not arm the alert again
  const lagging = step(gone.state, chain(6, [validator(1), validator(2)])).state;
  assert.deepEqual(types(step(lagging, chain(7, [validator(1), validator(2, { status: 8, inSet: false })]))), []);
});

test('the stake warning appears at 20% offline', () => {
  const at = (stake) => {
    const { events } = step(null, chain(5, [validator(1, { stake: (100n - stake) * VC }), validator(2, { stake: stake * VC, offlineSeconds: 4000 })]));
    return renderMessages(events, new Map(), 'https://x')[0];
  };
  assert.doesNotMatch(at(19n), /chain stops/);
  assert.match(at(20n), /20\.0% of active stake is offline/);
});

test('names are escaped, shortened and never linkable', () => {
  const { events } = step(null, chain(5, [validator(1, { offlineSeconds: 4000 })]));
  const [text] = renderMessages(events, new Map([[1, '<a href="x">claim-vc.com</a>\n\n@admin ' + 'z'.repeat(100)]]), 'https://x');
  const name = text.split('\n').find((line) => line.startsWith('Name:'));
  assert.match(name, /^Name: <code>&lt;a href="x"&gt;claim-vc\.com&lt;\/a&gt; @admin z+<\/code>$/);
  assert.ok(name.length < 130);
  assert.match(renderMessages(events, new Map(), 'https://x')[0], /Name: <code>anonymous<\/code>/);
  assert.doesNotMatch(renderMessages(events, null, 'https://x')[0], /Name:/);
});

test('many events are split under the Telegram limit without losing any', () => {
  const validators = Array.from({ length: 60 }, (_, i) => validator(i + 1, { offlineSeconds: 4000 }));
  const messages = renderMessages(step(null, chain(5, validators)).events, new Map(), 'https://x');
  assert.ok(messages.length > 1);
  assert.ok(messages.every((m) => m.length <= 4000));
  assert.equal(messages.join('').match(/Validator ID:/g).length, 60);
});

test('durations', () => {
  assert.deepEqual([59, 3600, 105_118, 432_000].map(formatDuration), ['0m', '1h 0m', '1d 5h', '5d']);
});
