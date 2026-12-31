import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, formatDuration, renderMessages, telegramHandle } from '../src/alerts.mjs';

const VC = 10n ** 18n;
const rules = { offlineThresholdSeconds: 1800, reminderSeconds: 86_400, stallSeconds: 1800 };
const validator = (id, extra = {}) => ({
  id,
  status: 0,
  deactivatedEpoch: 0,
  stake: 100n * VC,
  createdEpoch: 1,
  address: `0x${String(id).padStart(40, '0')}`,
  inSet: true,
  offlineSeconds: 0,
  ...extra,
});
const chain = (epoch, validators, extra = {}) => ({
  block: epoch * 100,
  blockTime: epoch * 14_400,
  now: epoch * 14_400,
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

test('a node that is behind is refused, so nothing is announced twice', () => {
  const down = step(null, chain(5, [validator(1, { offlineSeconds: 4000 })])).state;
  assert.throws(() => step(down, chain(5, [validator(1)], { block: 499 })), /RPC is behind/);
});

test('every poll moves lastBlock, so a stuck node the bot has seen past is refused', () => {
  const state = step(null, chain(5, [validator(1)])).state;
  const later = step(state, chain(5, [validator(1)], { block: 900 })).state;
  assert.equal(later.lastBlock, 900);
  assert.throws(() => step(later, chain(5, [validator(1)], { block: 600, now: 75_000 })), /RPC is behind/);
});

test('back online needs a reading of zero', () => {
  const down = step(null, chain(5, [validator(1, { offlineSeconds: 40_000 })])).state;
  const blip = step(down, chain(6, [validator(1, { offlineSeconds: 1500 })]));
  assert.deepEqual(types(blip), []);
  const back = step(blip.state, chain(7, [validator(1)]));
  assert.deepEqual(types(back), ['recovered:1']);
  assert.equal(back.events[0].wasOfflineSeconds, 40_000);
  // still offline after the short reading: it is a new outage
  assert.deepEqual(types(step(blip.state, chain(7, [validator(1, { offlineSeconds: 15_900 })]))), ['down:1']);
});

test('offline time that grew by less than the time between seals is a new outage', () => {
  const down = step(null, chain(5, [validator(1, { offlineSeconds: 3600 })])).state;
  assert.deepEqual(types(step(down, chain(6, [validator(1, { offlineSeconds: 12_600 })]))), ['down:1']);
  assert.deepEqual(types(step(down, chain(6, [validator(1, { offlineSeconds: 18_000 })]))), []);
  // after a seal the bot missed, the same outage is still the same outage
  assert.deepEqual(types(step(down, chain(8, [validator(1, { offlineSeconds: 46_800 })]))), []);
});

test('offline time that fell is a new outage', () => {
  const down = step(null, chain(5, [validator(1, { offlineSeconds: 90_000 })])).state;
  assert.deepEqual(types(step(down, chain(6, [validator(1, { offlineSeconds: 7000 })]))), ['down:1']);
});

test('short downtime under the threshold is not reported', () => {
  assert.deepEqual(types(step(null, chain(5, [validator(1, { offlineSeconds: 1799 })]))), []);
});

test('a new validator is announced once, even between epochs', () => {
  const state = step(null, chain(5, [validator(1)])).state;
  const added = step(state, chain(5, [validator(1), validator(2, { inSet: false })]));
  assert.deepEqual(types(added), ['new:2']);
  assert.deepEqual(types(step(added.state, chain(6, [validator(1), validator(2)]))), []);
});

test('removal, a worse status, reactivation and a second removal are each announced', () => {
  const gone = (status) => validator(2, { status, inSet: false, deactivatedEpoch: 6 });
  let state = step(null, chain(5, [validator(1), validator(2, { offlineSeconds: 4000 })])).state;
  const seen = [];
  const poll = (epoch, second) => {
    const result = step(state, chain(epoch, [validator(1), second]));
    seen.push(...types(result));
    state = result.state;
    return result;
  };
  const removed = poll(6, gone(8));
  assert.deepEqual(state.down, {});
  assert.match(renderMessages(removed.events, new Map(), 'https://x')[0], /offline too long\nEpoch: 6/);
  poll(7, gone(8));
  assert.match(renderMessages(poll(8, gone(128)).events, new Map(), 'https://x')[0], /double signing/);
  poll(9, validator(2));
  poll(10, validator(2, { offlineSeconds: 4000 }));
  poll(11, gone(8));
  assert.deepEqual(seen, ['deactivated:2', 'deactivated:2', 'reactivated:2', 'down:2', 'deactivated:2']);
});

test('a validator already removed at first run can still be reactivated', () => {
  const state = step(null, chain(5, [validator(1), validator(2, { status: 8, inSet: false })])).state;
  assert.deepEqual(types(step(state, chain(5, [validator(1), validator(2, { inSet: false })], { block: 501 }))), ['reactivated:2']);
});

test('a chain that stops is reported once, and again when it restarts', () => {
  const at = (age) => chain(5, [validator(1)], { now: 72_000 + age });
  let result = step(null, at(1799));
  assert.deepEqual(result.events, []);
  result = step(result.state, at(1800));
  assert.deepEqual(result.events.map((e) => e.type), ['chainStalled']);
  assert.match(renderMessages(result.events, new Map(), 'https://x')[0], /No new block for 30m/);
  assert.deepEqual(step(result.state, at(4000)).events, []);
  const resumed = step(result.state, chain(5, [validator(1)], { block: 501, blockTime: 79_200, now: 79_200 }));
  assert.deepEqual(resumed.events, [{ type: 'chainResumed', seconds: 7200 }]);
});

test('a removed validator does not count towards the offline stake', () => {
  const { events } = step(null, chain(5, [
    validator(1, { stake: 700n * VC }),
    validator(2, { stake: 200n * VC, status: 8 }),
    validator(3, { stake: 100n * VC, offlineSeconds: 4000 }),
  ]));
  assert.equal(events[0].offlineStakePercent, 12.5);
});

test('time left counts from now, not from the seal', () => {
  const { events } = step(null, chain(5, [validator(1, { offlineSeconds: 86_400 })], { now: 72_000 + 7200, blockTime: 79_200 }));
  assert.match(renderMessages(events, new Map(), 'https://x')[0], /: 3d 22h left/);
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
  const [text] = renderMessages(events, new Map([[1, { name: '<a href="x">claim-vc.com</a>\n\n@admin ' + 'z'.repeat(100) }]]), 'https://x');
  const name = text.split('\n').find((line) => line.startsWith('Name:'));
  assert.match(name, /^Name: <code>&lt;a href="x"&gt;claim-vc\.com&lt;\/a&gt; @admin z+<\/code>$/);
  assert.ok(name.length < 130);
  assert.match(renderMessages(events, new Map([[1, {}]]), 'https://x')[0], /Name: <code>anonymous<\/code>/);
  assert.doesNotMatch(renderMessages(events, new Map(), 'https://x')[0], /Name:/);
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

test('only a Telegram username link becomes a tag', () => {
  assert.equal(telegramHandle({ contact: 'https://t.me/Digital_Mario', website: 'https://t.me/other_one' }), 'Digital_Mario');
  assert.equal(telegramHandle({ contact: 'https://x.com/someone', website: 'http://telegram.me/BigTman123/' }), 'BigTman123');
  for (const link of [
    'https://t.me/+AbCdEf12345',
    'https://t.me/joinchat/AbCdEf12345',
    'https://t.me/share/url?url=x',
    'https://t.me/somechannel/23',
    'https://t.me/some_bot',
    'https://t.me/abc',
    'https://t.me/VinuChain',
    'https://t.me/VinuChain_Support',
    'https://t.me/group_admin',
    'https://t.me/vinu_news',
    'https://t.me/vinu_chain',
    'https://t.me/TheVinuChain',
    'https://t.me/VinuTeam',
    'https://t.me/VinuMod',
    'https://t.me/VinuMods',
    'https://t.me/VinuStaff',
    'https://t.me/VinuHelp',
    'https://t.me/Vinu_Moderator',
    'https://t.me/VinuFoundation',
    'https://t.me/telegram',
    'https://name.t.me.evil.com',
    'https://evil.com/https://t.me/someone',
    'https://t.me.evil.com/someone',
    'https://t.me/a"><b>x',
    'someone@t.me',
  ]) {
    assert.equal(telegramHandle({ contact: link }), null, link);
  }
  assert.equal(telegramHandle(undefined), null);
  assert.equal(telegramHandle({ website: 'https://BigTman123.t.me' }), 'BigTman123');
  assert.equal(telegramHandle({ contact: 'https://t.me/abcd?direct' }), 'abcd');
  // every handle validators publish today
  for (const handle of ['BigTman123', 'milltayishere', 'MelkorVINU', 'Digital_Mario', 'imaldev', 'bartoosz', 'linkwith_yasin']) {
    assert.equal(telegramHandle({ contact: `https://t.me/${handle}` }), handle);
  }
});

test('a long name is never cut in the middle of a character', () => {
  const { events } = step(null, chain(5, [validator(1, { offlineSeconds: 4000 })]));
  const [text] = renderMessages(events, new Map([[1, { name: 'a'.repeat(63) + '\u{1F600}\u{1F600}' }]]), 'https://x');
  assert.ok(text.isWellFormed());
  assert.match(text, /a\u{1F600}<\/code>/u);
  // a record can already hold half a character: JSON allows it
  const [broken] = renderMessages(events, new Map([[1, JSON.parse('{"name":"x\\ud800"}')]]), 'https://x');
  assert.ok(broken.isWellFormed());
});

test('the tag is added to every validator alert, outside <code>', () => {
  const { events } = step(null, chain(5, [validator(1, { offlineSeconds: 4000 })]));
  const [text] = renderMessages(events, new Map([[1, { name: 'Node', contact: 'https://t.me/imaldev' }]]), 'https://x');
  assert.match(text, /^Contact \(set by the validator\): @imaldev$/m);
});

test('a new validator with no record yet is not called anonymous', () => {
  const state = step(null, chain(5, [validator(1)])).state;
  const { events } = step(state, chain(5, [validator(1), validator(2, { inSet: false })], { block: 501 }));
  assert.doesNotMatch(renderMessages(events, new Map([[2, {}]]), 'https://x')[0], /Name:/);
  assert.match(renderMessages(events, new Map([[2, { name: 'Early' }]]), 'https://x')[0], /Name: <code>Early/);
});
