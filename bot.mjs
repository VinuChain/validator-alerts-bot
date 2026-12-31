#!/usr/bin/env node
// VinuChain validator alerts for Telegram. Flags: --once (one poll), --dry-run (print, save nothing),
// --queue (check and save the messages without sending), --send (send what is queued, check nothing).
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { evaluate, renderMessages } from './src/alerts.mjs';
import { createRpc, hasNameRecord, readChain } from './src/chain.mjs';
import { createSender, Undeliverable } from './src/telegram.mjs';

const env = process.env;
const once = process.argv.includes('--once');
const dryRun = process.argv.includes('--dry-run');
const queueOnly = process.argv.includes('--queue');
const sendOnly = process.argv.includes('--send');
const sending = !dryRun && !queueOnly;

function number(name, fallback) {
  const value = Number(env[name] || fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

const config = {
  rpcUrl: env.RPC_URL || 'https://rpc.vinuchain.org',
  namesUrl: env.NAMES_URL || 'https://www.vinuchain.org/api/staking/validator-metadata?network=mainnet',
  explorerUrl: env.EXPLORER_URL || 'https://mainnet.vinuexplorer.org',
  stateFile: env.STATE_FILE || 'state.json',
  chatId: env.TELEGRAM_CHAT_ID || '@VinuChain',
  threadId: number('TELEGRAM_THREAD_ID', 23),
  pollSeconds: number('POLL_SECONDS', 60),
  rules: {
    offlineThresholdSeconds: number('OFFLINE_THRESHOLD_SECONDS', 1800),
    reminderSeconds: number('REMINDER_HOURS', 24) * 3600,
    stallSeconds: number('STALL_MINUTES', 30) * 60,
  },
};

const token = !sending
  ? ''
  : (env.TELEGRAM_BOT_TOKEN_FILE
      ? readFileSync(env.TELEGRAM_BOT_TOKEN_FILE, 'utf8')
      : (env.TELEGRAM_BOT_TOKEN ?? '')
    ).trim();
if (sending && !token) throw new Error('set TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_TOKEN_FILE');

const rpc = createRpc(config.rpcUrl);
const send = createSender({ token, chatId: config.chatId, threadId: config.threadId, apiBase: env.TELEGRAM_API_BASE });
const log = (message) => console.log(`${new Date().toISOString()} ${token ? message.replaceAll(token, '<token>') : message}`);

/**
 * The state file also holds the messages Telegram has not accepted yet. A missing file is a first
 * run. A damaged one stops the bot, so alerts are never silently reset.
 */
function loadState() {
  let text;
  try {
    text = readFileSync(config.stateFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { state: null, pending: [] };
    throw error;
  }
  const { pending = [], ...state } = JSON.parse(text);
  if (state.version !== 1) throw new Error(`unknown state version in ${config.stateFile}`);
  return { state, pending };
}

function saveState(state, pending) {
  const text = `${JSON.stringify({ ...state, pending }, null, 2)}\n`;
  writeFileSync(`${config.stateFile}.tmp`, text);
  renameSync(`${config.stateFile}.tmp`, config.stateFile);
}

/**
 * Sends in order and records each success, so a failure never repeats what already arrived.
 * A message Telegram can never accept is logged and dropped, so it cannot block later alerts.
 */
async function deliver(state, pending) {
  while (pending.length) {
    try {
      await send(pending[0]);
    } catch (error) {
      if (!(error instanceof Undeliverable)) throw error;
      log(`message dropped, ${error.message}: ${JSON.stringify(pending[0])}`);
      process.exitCode = 1; // shows the run as failed, so someone looks
    }
    pending.shift();
    saveState(state, pending);
  }
}

async function fetchProfiles() {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(config.namesUrl, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { stakers } = await res.json();
      return new Map(stakers.map((s) => [Number(s.id), s.stakerInfo ?? {}]));
    } catch (error) {
      log(`validator records unavailable (try ${attempt} of 3): ${error.message}`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  return new Map();
}

/** Records by validator id: {} means none was ever set, a missing id means it could not be read. */
async function profilesFor(events) {
  const ids = [...new Set(events.flatMap((e) => (e.validator ? [e.validator.id] : [])))];
  if (!ids.length) return new Map();
  const profiles = await fetchProfiles();
  for (const id of ids.filter((i) => !profiles.has(i))) {
    try {
      if (!(await hasNameRecord(rpc, id))) profiles.set(id, {});
    } catch (error) {
      log(`record of #${id} unavailable: ${error.message}`);
    }
  }
  return profiles;
}

async function poll() {
  const { state: previous, pending } = loadState();
  if (sending) await deliver(previous, pending);
  if (sendOnly) return previous;
  const { events, state } = evaluate(previous, await readChain(rpc), config.rules);
  const messages = events.length ? renderMessages(events, await profilesFor(events), config.explorerUrl) : [];
  const summary = events.map((e) => (e.validator ? `${e.type} #${e.validator.id}` : e.type)).join(', ');
  if (dryRun) {
    for (const message of messages) console.log(`\n${message}\n`);
    if (events.length) log(`would send: ${summary}`);
    return state;
  }
  const queued = [...pending, ...messages];
  saveState(state, queued); // queued before sending, so nothing is lost if a send fails
  if (sending) await deliver(state, queued);
  if (events.length) log(`${sending ? 'sent' : 'queued'}: ${summary}`);
  return state;
}

for (;;) {
  try {
    const state = await poll();
    if (once && !sendOnly) log(`checked epoch ${state.lastEpoch}, ${state.lastValidatorId} validators`);
  } catch (error) {
    log(`poll failed: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}`);
    if (once) process.exitCode = 1;
  }
  if (once) break;
  await new Promise((resolve) => setTimeout(resolve, config.pollSeconds * 1000));
}
