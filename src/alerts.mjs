// What changed since the last poll, and how to say it. Pure functions, no I/O.
const WITHDRAWN_BIT = 1;
const OFFLINE_BIT = 1 << 3;
const DOUBLESIGN_BIT = 1 << 7;
/** Consensus needs more than two thirds of the stake, so warn well before a third is offline. */
const STAKE_WARNING_PERCENT = 20;
const MESSAGE_LIMIT = 4000;

/**
 * @returns {{ events: object[], state: object }} `state` is what to save once every event is sent.
 * With no previous state this takes a baseline: only validators that are offline now are reported.
 */
export function evaluate(previous, chain, { offlineThresholdSeconds, reminderSeconds }) {
  const events = [];
  const statuses = { ...previous?.statuses };
  const down = { ...previous?.down };
  const lastValidatorId = Math.max(previous?.lastValidatorId ?? 0, chain.lastValidatorId);
  // Offline figures only change when an epoch is sealed. A lagging RPC node can also
  // answer with an older epoch, which must not be read as a recovery.
  const newEpoch = chain.epoch > (previous?.lastEpoch ?? 0);

  const inSet = chain.validators.filter((v) => v.inSet);
  const totalStake = inSet.reduce((sum, v) => sum + v.stake, 0n);
  const offlineStake = inSet
    .filter((v) => v.offlineSeconds >= offlineThresholdSeconds)
    .reduce((sum, v) => sum + v.stake, 0n);
  const percent = (stake) => (totalStake ? Number((stake * 100_000n) / totalStake) / 1000 : 0);
  const context = {
    epoch: chain.epoch,
    deactivateAfterSeconds: chain.deactivateAfterSeconds,
    offlineStakePercent: percent(offlineStake),
  };

  for (const v of chain.validators) {
    const isNew = previous && v.id > previous.lastValidatorId && v.createdEpoch > 0;
    if (isNew) events.push({ type: 'new', validator: v, ...context });

    // SFC status bits are only ever set, so keep what was seen before.
    const before = statuses[v.id] ?? 0;
    statuses[v.id] = before | v.status;
    if (previous && v.status !== 0 && before === 0) {
      events.push({ type: 'deactivated', validator: v, ...context });
    }
    if (statuses[v.id] !== 0) {
      delete down[v.id];
      continue;
    }

    if (!newEpoch) continue;
    const tracked = down[v.id];
    const isOffline = v.inSet && v.offlineSeconds >= offlineThresholdSeconds;
    const stakePercent = percent(v.stake);

    if (isOffline) {
      const due = !tracked || chain.epochEndTime - tracked.lastAlertAt >= reminderSeconds;
      if (due) {
        events.push({ type: tracked ? 'stillDown' : 'down', validator: v, stakePercent, ...context });
      }
      down[v.id] = {
        lastAlertAt: due ? chain.epochEndTime : tracked.lastAlertAt,
        offlineSeconds: v.offlineSeconds,
      };
    } else if (tracked) {
      if (v.inSet) {
        events.push({ type: 'recovered', validator: v, wasOfflineSeconds: tracked.offlineSeconds, ...context });
      }
      delete down[v.id];
    }
  }

  return {
    events,
    state: {
      version: 1,
      lastValidatorId,
      lastEpoch: Math.max(previous?.lastEpoch ?? 0, chain.epoch),
      statuses,
      down,
    },
  };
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

/** Names are chosen by validators, so keep them short and inside <code>, which Telegram never links. */
function nameLine(names, id) {
  if (!names) return null; // the name service did not answer: better no line than a wrong one
  const name = (names.get(id) ?? '').replace(/\s+/g, ' ').trim().slice(0, 64);
  return `Name: <code>${escapeHtml(name || 'anonymous')}</code>`;
}

function renderEvent(event, names, explorerUrl) {
  const { validator: v, type } = event;
  const who = [`Validator ID: <b>${v.id}</b>`, nameLine(names, v.id)];
  const offline = () => {
    const left = event.deactivateAfterSeconds - v.offlineSeconds;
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
  } else if (type === 'deactivated') {
    const reason =
      v.status & DOUBLESIGN_BIT
        ? 'double signing'
        : v.status & OFFLINE_BIT
          ? 'offline too long'
          : v.status & WITHDRAWN_BIT
            ? 'stake withdrawn'
            : `status ${v.status}`;
    lines = ['⚫ <b>Validator Deactivated</b>', ...who, `Reason: ${reason}`, `Epoch: ${event.epoch}`];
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
export function renderMessages(events, names, explorerUrl) {
  const messages = [];
  for (const text of events.map((e) => renderEvent(e, names, explorerUrl))) {
    const last = messages.at(-1);
    if (last && last.length + text.length + 2 <= MESSAGE_LIMIT) messages[messages.length - 1] = `${last}\n\n${text}`;
    else messages.push(text);
  }
  return messages;
}
