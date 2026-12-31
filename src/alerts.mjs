// What changed since the last poll, and how to say it. Pure functions, no I/O.
const WITHDRAWN_BIT = 1;
const OFFLINE_BIT = 1 << 3;
const DOUBLESIGN_BIT = 1 << 7;
/** Consensus needs more than two thirds of the stake, so warn well before a third is offline. */
const STAKE_WARNING_PERCENT = 20;
const MESSAGE_LIMIT = 4000;
/** While a validator stays offline, its offline time grows by the time between two seals. */
const SAME_OUTAGE_SLACK_SECONDS = 600;

/**
 * @returns {{ events: object[], state: object }} `state` is what to save.
 * With no previous state this takes a baseline: only what is wrong now is reported.
 */
export function evaluate(previous, chain, { offlineThresholdSeconds, reminderSeconds, stallSeconds }) {
  // A node that is behind would undo what has been reported, then report it all again.
  if (previous && chain.block < previous.lastBlock) {
    throw new Error(`RPC is behind: block ${chain.block} is older than ${previous.lastBlock}`);
  }
  const events = [];
  const statuses = {};
  const down = { ...previous?.down };
  let stalled = previous?.stalled;

  // A chain with a third of its stake offline seals no epoch, so watch its blocks as well.
  const blockAge = chain.now - chain.blockTime;
  if (blockAge >= stallSeconds && !stalled) {
    events.push({ type: 'chainStalled', seconds: blockAge });
    stalled = { since: chain.blockTime };
  } else if (blockAge < stallSeconds && stalled) {
    events.push({ type: 'chainResumed', seconds: chain.blockTime - stalled.since });
    stalled = undefined;
  }

  // Offline figures only change when an epoch is sealed.
  const newEpoch = chain.epoch > (previous?.lastEpoch ?? 0);
  // A removed validator stays in the sealed set, but no longer counts towards consensus.
  const active = chain.validators.filter((v) => v.inSet && v.status === 0);
  const totalStake = active.reduce((sum, v) => sum + v.stake, 0n);
  const offlineStake = active
    .filter((v) => v.offlineSeconds >= offlineThresholdSeconds)
    .reduce((sum, v) => sum + v.stake, 0n);
  const percent = (stake) => (totalStake ? Number((stake * 100_000n) / totalStake) / 1000 : 0);
  const context = {
    epoch: chain.epoch,
    deactivateAfterSeconds: chain.deactivateAfterSeconds,
    secondsSinceSeal: Math.max(0, chain.now - chain.epochEndTime),
    offlineStakePercent: percent(offlineStake),
  };

  for (const v of chain.validators) {
    if (previous && v.id > previous.lastValidatorId && v.createdEpoch > 0) {
      events.push({ type: 'new', validator: v, ...context });
    }

    const before = previous?.statuses[v.id] ?? 0;
    statuses[v.id] = v.status;
    // The status only rises while a validator is removed, and returns to 0 when it is reactivated.
    if (previous && v.status > before) events.push({ type: 'deactivated', validator: v, ...context });
    if (before !== 0 && v.status === 0) events.push({ type: 'reactivated', validator: v, ...context });
    if (v.status !== 0) {
      delete down[v.id];
      continue;
    }

    if (!newEpoch) continue;
    const tracked = down[v.id];
    if (!v.inSet) {
      delete down[v.id];
    } else if (v.offlineSeconds >= offlineThresholdSeconds) {
      // Less offline time than a continuous outage would show means it came back and dropped again.
      const again =
        !tracked ||
        tracked.offlineSeconds < offlineThresholdSeconds ||
        v.offlineSeconds <
          tracked.offlineSeconds + chain.epochEndTime - (tracked.readAt ?? tracked.lastAlertAt) - SAME_OUTAGE_SLACK_SECONDS;
      const due = again || chain.epochEndTime - tracked.lastAlertAt >= reminderSeconds;
      if (due) {
        const type = again ? 'down' : 'stillDown';
        events.push({ type, validator: v, stakePercent: percent(v.stake), ...context });
      }
      down[v.id] = {
        lastAlertAt: due ? chain.epochEndTime : tracked.lastAlertAt,
        offlineSeconds: v.offlineSeconds,
        reportedSeconds: v.offlineSeconds,
        readAt: chain.epochEndTime,
      };
    } else if (tracked && v.offlineSeconds === 0) {
      events.push({ type: 'recovered', validator: v, wasOfflineSeconds: tracked.reportedSeconds, ...context });
      delete down[v.id];
    } else if (tracked) {
      down[v.id] = { ...tracked, offlineSeconds: v.offlineSeconds, readAt: chain.epochEndTime };
    }
  }

  const state = {
    version: 1,
    lastValidatorId: chain.lastValidatorId,
    lastEpoch: Math.max(previous?.lastEpoch ?? 0, chain.epoch),
    statuses,
    down,
    ...(stalled ? { stalled } : {}),
    // Saved on every poll, so that a node stuck at an old block is refused rather than called a stall.
    lastBlock: chain.block,
  };
  return { events, state };
}

const escapeHtml = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function formatDuration(seconds) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const formatStake = (wei) => `${(wei / 10n ** 18n).toLocaleString('en-US')} VC`;

const USERNAME = '([a-z][a-z0-9_]{3,31})';
/** t.me/name, telegram.me/name or name.t.me, with or without a query. */
const TELEGRAM_LINK = new RegExp(
  `^https?://(?:(?:www\\.)?(?:t|telegram)\\.me/${USERNAME}/?|${USERNAME}\\.t\\.me/?)(?:\\?[^#]*)?$`,
  'i',
);
/** Telegram features and bots. */
const NOT_A_PERSON = /^(share|joinchat|addstickers|addlist|addemoji|proxy|socks|invoice|boost|giftcode)$|bot$/i;
/** Looks like this group or its staff. Matched without underscores; no pattern catches every lookalike. */
const LOOKS_LIKE_STAFF = /admin|support|help|staff|official|team|moderator|mods?$|foundation|telegram|vinuchain|vinunews/i;

/** The Telegram username a validator published as its contact or website, if it did. */
export function telegramHandle({ contact, website } = {}) {
  for (const link of [contact, website]) {
    const found = typeof link === 'string' ? TELEGRAM_LINK.exec(link.trim()) : null;
    const handle = found?.[1] ?? found?.[2];
    if (handle && !NOT_A_PERSON.test(handle) && !LOOKS_LIKE_STAFF.test(handle.replaceAll('_', ''))) return handle;
  }
  return null;
}

/** Names are chosen by validators, so keep them short and inside <code>, which Telegram never links. */
function nameLine(profile) {
  if (!profile) return null; // it has a record that could not be read: no line beats a wrong one
  // Half a character is not valid text: repair any in the record, and cut by code point.
  const name = Array.from(String(profile.name ?? '').toWellFormed().replace(/\s+/g, ' ').trim()).slice(0, 64).join('');
  return `Name: <code>${escapeHtml(name || 'anonymous')}</code>`;
}

/** Outside <code>, so that Telegram notifies the person. The pattern leaves nothing to escape. */
function contactLine(profile) {
  const handle = telegramHandle(profile);
  return handle ? `Contact (set by the validator): @${handle}` : null;
}

function renderEvent(event, profiles, explorerUrl) {
  const { validator: v, type } = event;
  if (type === 'chainStalled') {
    return [
      '🚨 <b>VinuChain may have stopped</b>',
      `No new block for ${formatDuration(event.seconds)}, as seen by the public RPC.`,
    ].join('\n');
  }
  if (type === 'chainResumed') {
    return ['🟢 <b>VinuChain blocks are back</b>', `The gap was at most ${formatDuration(event.seconds)}.`].join('\n');
  }
  const profile = profiles.get(v.id);
  // A new validator usually publishes its record later, so "anonymous" would be premature.
  const unnamed = type === 'new' && !profile?.name;
  const who = [`Validator ID: <b>${v.id}</b>`, unnamed ? null : nameLine(profile), contactLine(profile)];
  const offline = () => {
    const left = event.deactivateAfterSeconds - v.offlineSeconds - event.secondsSinceSeal;
    return [
      `Offline time: <b>${formatDuration(v.offlineSeconds)}</b>`,
      `Epoch: ${event.epoch}`,
      `Stake: ${formatStake(v.stake)} (${event.stakePercent.toFixed(2)}% of active stake)`,
      left > 0
        ? `Removed after ${formatDuration(event.deactivateAfterSeconds)} offline: ${formatDuration(left)} left`
        : null,
      event.offlineStakePercent >= STAKE_WARNING_PERCENT
        ? `⚠️ <b>${event.offlineStakePercent.toFixed(1)}% of active stake is offline. The chain stops at about 33%.</b>`
        : null,
    ];
  };

  let lines;
  if (type === 'down') lines = ['🔴 <b>Validator Down</b>', ...who, ...offline()];
  else if (type === 'stillDown') lines = ['🟠 <b>Validator Still Down</b>', ...who, ...offline()];
  else if (type === 'recovered') {
    lines = [
      '🟢 <b>Validator Back Online</b>',
      ...who,
      `Last reported offline time: ${formatDuration(event.wasOfflineSeconds)}`,
      `Epoch: ${event.epoch}`,
    ];
  } else if (type === 'reactivated') {
    lines = ['🔵 <b>Validator Reactivated</b>', ...who, `Stake: ${formatStake(v.stake)}`];
  } else if (type === 'deactivated') {
    const reason =
      v.status & DOUBLESIGN_BIT
        ? 'double signing'
        : v.status & OFFLINE_BIT
          ? 'offline too long'
          : v.status & WITHDRAWN_BIT
            ? 'stake withdrawn'
            : `status ${v.status}`;
    lines = ['⚫ <b>Validator Deactivated</b>', ...who, `Reason: ${reason}`, `Epoch: ${v.deactivatedEpoch || event.epoch}`];
  } else {
    lines = [
      '🆕 <b>New Validator</b>',
      ...who,
      `Stake: ${formatStake(v.stake)}`,
      `Address: <a href="${explorerUrl}/address/${v.address}">${v.address.slice(0, 8)}…${v.address.slice(-6)}</a>`,
    ];
  }
  return lines.filter(Boolean).join('\n');
}

/** Joins the events into as few messages as Telegram's length limit allows. */
export function renderMessages(events, profiles, explorerUrl) {
  const messages = [];
  for (const text of events.map((e) => renderEvent(e, profiles, explorerUrl))) {
    const last = messages.at(-1);
    if (last && last.length + text.length + 2 <= MESSAGE_LIMIT) messages[messages.length - 1] = `${last}\n\n${text}`;
    else messages.push(text);
  }
  return messages;
}
