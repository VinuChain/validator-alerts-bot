#!/usr/bin/env node
// VinuChain validator alerts for Telegram. Flags: --once (one poll), --dry-run (print, save nothing).
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { evaluate, renderMessages } from './src/alerts.mjs';
import { createRpc, readChain } from './src/chain.mjs';
import { createSender } from './src/telegram.mjs';

const env = process.env;
const once = process.argv.includes('--once');
const dryRun = process.argv.includes('--dry-run');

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
  },
};

const token = dryRun
  ? ''
  : (env.TELEGRAM_BOT_TOKEN_FILE
      ? readFileSync(env.TELEGRAM_BOT_TOKEN_FILE, 'utf8')
      : (env.TELEGRAM_BOT_TOKEN ?? '')
    ).trim();
if (!dryRun && !token) throw new Error('set TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_TOKEN_FILE');

const rpc = createRpc(config.rpcUrl);
const send = createSender({ token, chatId: config.chatId, threadId: config.threadId, apiBase: env.TELEGRAM_API_BASE });
const log = (message) => console.log(`${new Date().toISOString()} ${token ? message.replaceAll(token, '<token>') : message}`);

/** A missing file is a first run. A damaged one stops the bot, so alerts are never silently reset. */
function loadState() {
  let text;
  try {
    text = readFileSync(config.stateFile, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const state = JSON.parse(text);
  if (state.version !== 1) throw new Error(`unknown state version in ${config.stateFile}`);
  return state;
}

function saveState(state) {
  const text = `${JSON.stringify(state, null, 2)}\n`;
  writeFileSync(`${config.stateFile}.tmp`, text);
  renameSync(`${config.stateFile}.tmp`, config.stateFile);
}

async function fetchNames() {
  try {
    const res = await fetch(config.namesUrl, { signal: AbortSignal.timeout(50_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { stakers } = await res.json();
    return new Map(stakers.map((s) => [Number(s.id), String(s.stakerInfo?.name ?? '')]));
  } catch (error) {
    log(`validator names unavailable: ${error.message}`);
    return null;
  }
}

async function poll() {
  const previous = loadState();
  const { events, state } = evaluate(previous, await readChain(rpc), config.rules);
  if (events.length) {
    for (const message of renderMessages(events, await fetchNames(), config.explorerUrl)) {
      if (dryRun) console.log(`\n${message}\n`);
      else await send(message);
    }
    log(`${dryRun ? 'would send' : 'sent'}: ${events.map((e) => `${e.type} #${e.validator.id}`).join(', ')}`);
  }
  // Saved only after sending, so a failed send is retried on the next poll.
  if (!dryRun && JSON.stringify(state) !== JSON.stringify(previous)) saveState(state);
  return state;
}

for (;;) {
  try {
    const state = await poll();
    if (once) log(`checked epoch ${state.lastEpoch}, ${state.lastValidatorId} validators`);
  } catch (error) {
    log(`poll failed: ${error.message}${error.cause ? ` (${error.cause.code ?? error.cause.message})` : ''}`);
    if (once) process.exitCode = 1;
  }
  if (once) break;
  await new Promise((resolve) => setTimeout(resolve, config.pollSeconds * 1000));
}
