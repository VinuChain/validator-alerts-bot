// Runs the real bot.mjs against a fake RPC node and a fake Telegram.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const bot = fileURLToPath(new URL('../bot.mjs', import.meta.url));
const run = promisify(execFile);
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const hex = (...values) => `0x${values.map(word).join('')}`;

async function harness(t) {
  const world = {
    epoch: 100,
    validators: [{ offline: 0 }, { offline: 7200 }],
    sent: [],
    telegramError: null,
    failAfter: Infinity,
    rpcFail: false,
    rpcHang: false,
    blockReads: 0,
    onBlockRead: null,
    block: 16,
    nameRecords: new Set([2]),
    nameFailures: 0,
    names: [{ id: 2, stakerInfo: { name: 'Node Two' } }],
  };
  const answer = ({ method, params, id }) => {
    if (method === 'eth_getBlockByNumber') {
      world.onBlockRead?.((world.blockReads += 1));
      const now = Math.floor(Date.now() / 1000);
      return { id, result: { number: `0x${world.block.toString(16)}`, timestamp: `0x${now.toString(16)}` } };
    }
    const data = params[0].data;
    const selector = data.slice(0, 10);
    const args = (data.slice(10).match(/.{64}/g) ?? []).map((w) => Number(BigInt(`0x${w}`)));
    if (world.rpcFail && selector === '0xe261641a') return { id, error: { message: 'boom' } };
    const results = {
      '0x7cacb1d6': () => hex(world.epoch),
      '0xc7be95de': () => hex(world.validators.length),
      '0x2cedb097': () => hex(7200, 432000),
      '0xb88a37e2': () => hex(32, world.validators.length, ...world.validators.map((_, i) => i + 1)),
      '0x39b80c00': () => hex(world.epoch * 14400, 0),
      '0xb5d89627': () => hex(0, 0, 0, 10n ** 21n, 1, 1, 0xabc),
      '0xe261641a': () => hex(world.validators[args[1] - 1].offline),
      '0x1a3cd59a': () => (world.nameRecords.has(args[0]) ? hex(32, 1, 0x61n << 248n) : hex(32, 0)),
    };
    return { id, result: results[selector]() };
  };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (world.rpcHang) return; // accepted, never answered
      let reply;
      if (req.url === '/names') {
        if (world.nameFailures-- > 0) res.statusCode = 502;
        reply = { stakers: world.names };
      }
      else if (req.url.startsWith('/botTEST:TOKEN/')) {
        if (world.telegramError) reply = world.telegramError;
        else if (world.sent.length >= world.failAfter) reply = { ok: false, error_code: 500, description: 'down' };
        else {
          world.sent.push(JSON.parse(body));
          reply = { ok: true };
        }
      } else {
        const json = JSON.parse(body);
        reply = Array.isArray(json) ? json.map(answer) : answer(json);
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(join(tmpdir(), 'vab-'));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stateFile = join(dir, 'state.json');
  const env = {
    ...process.env,
    RPC_URL: base,
    NAMES_URL: `${base}/names`,
    TELEGRAM_API_BASE: base,
    TELEGRAM_BOT_TOKEN: 'TEST:TOKEN',
    TELEGRAM_BOT_TOKEN_FILE: '',
    STATE_FILE: stateFile,
  };
  const once = async (...flags) => {
    try {
      const { stdout } = await run(process.execPath, [bot, '--once', ...flags], { env });
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.code, stdout: error.stdout };
    }
  };
  return { world, once, stateFile, env, dir };
}

test('posts into topic 23, once, and saves state', async (t) => {
  const { world, once, stateFile } = await harness(t);
  assert.equal((await once()).code, 0);
  assert.equal(world.sent.length, 1);
  assert.equal(world.sent[0].chat_id, '@VinuChain');
  assert.equal(world.sent[0].message_thread_id, 23);
  assert.match(world.sent[0].text, /Validator Down[\s\S]*<b>2<\/b>[\s\S]*Node Two[\s\S]*2h 0m/);
  assert.ok(existsSync(stateFile));
  await once();
  assert.equal(world.sent.length, 1);
});

test('a failed send is retried on the next run and never logs the token', async (t) => {
  const { world, once, stateFile } = await harness(t);
  world.telegramError = { ok: false, error_code: 403, description: 'no rights for TEST:TOKEN' };
  const failed = await once();
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /Telegram 403/);
  assert.doesNotMatch(failed.stdout, /TEST:TOKEN/);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).pending.length, 1);
  world.telegramError = null;
  await once();
  await once();
  assert.equal(world.sent.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).pending, []);
});

test('a failure part way through never repeats what already arrived', async (t) => {
  const { world, once } = await harness(t);
  world.validators = Array.from({ length: 40 }, () => ({ offline: 7200 }));
  world.failAfter = 1;
  for (let i = 0; i < 3; i += 1) assert.equal((await once()).code, 1);
  assert.equal(world.sent.length, 1);
  world.failAfter = Infinity;
  assert.equal((await once()).code, 0);
  const ids = world.sent.flatMap((m) => m.text.match(/Validator ID: <b>\d+/g));
  assert.ok(world.sent.length > 1);
  assert.equal(ids.length, 40);
  assert.equal(new Set(ids).size, 40);
});

test('says anonymous only when no name record exists', async (t) => {
  const { world, once } = await harness(t);
  world.names = [];
  await once();
  assert.doesNotMatch(world.sent[0].text, /Name:/);
  Object.assign(world, { epoch: 101, block: 17 });
  world.nameRecords = new Set();
  world.validators[0].offline = 7200;
  await once();
  assert.match(world.sent[1].text, /Name: <code>anonymous<\/code>/);
});

test('a failed chain read sends nothing and keeps the state', async (t) => {
  const { world, once, stateFile } = await harness(t);
  await once();
  const before = readFileSync(stateFile, 'utf8');
  Object.assign(world, { epoch: 101, block: 17, rpcFail: true });
  world.validators[1].offline = 0;
  assert.equal((await once()).code, 1);
  assert.equal(world.sent.length, 1);
  assert.equal(readFileSync(stateFile, 'utf8'), before);
});

test('a damaged state file stops the bot instead of resetting it', async (t) => {
  const { world, once, stateFile } = await harness(t);
  writeFileSync(stateFile, '{not json');
  assert.equal((await once()).code, 1);
  assert.equal(world.sent.length, 0);
});

test('dry run sends nothing and saves nothing', async (t) => {
  const { world, once, stateFile } = await harness(t);
  const result = await once('--dry-run');
  assert.match(result.stdout, /Validator Down/);
  assert.equal(world.sent.length, 0);
  assert.ok(!existsSync(stateFile));
});

test('a message Telegram can never accept is dropped, and later alerts still arrive', async (t) => {
  const { world, once, stateFile } = await harness(t);
  world.telegramError = { ok: false, error_code: 400, description: "Bad Request: can't parse entities" };
  assert.equal((await once()).code, 1);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).pending, []);
  world.telegramError = null;
  Object.assign(world, { epoch: 101, block: 17 });
  world.validators[0].offline = 7200;
  assert.equal((await once()).code, 0);
  assert.equal(world.sent.length, 1);
});

test('a missing topic keeps the message for later', async (t) => {
  const { world, once, stateFile } = await harness(t);
  world.telegramError = { ok: false, error_code: 400, description: 'Bad Request: message thread not found' };
  assert.equal((await once()).code, 1);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).pending.length, 1);
});

test('--queue saves without sending or needing the token, --send delivers without reading the chain', async (t) => {
  const { world, once, stateFile } = await harness(t);
  assert.equal((await once('--queue')).code, 0);
  assert.equal(world.sent.length, 0);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).pending.length, 1);
  // a second check before anything is sent keeps the first message and adds the next
  Object.assign(world, { epoch: 101, block: 17 });
  world.validators[0].offline = 7200;
  await once('--queue');
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).pending.length, 2);
  world.rpcFail = true;
  assert.equal((await once('--send')).code, 0);
  assert.equal(world.sent.length, 2);
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).pending, []);
});

test('the names service is asked again after a failure', async (t) => {
  const { world, once } = await harness(t);
  world.nameFailures = 2;
  await once();
  assert.match(world.sent[0].text, /Node Two/);
});

// .github/run-loop.sh, as the workflow runs it: a state worktree and a remote to push to.
async function loopHarness(t) {
  const { world, env, dir } = await harness(t);
  const slash = (path) => path.replaceAll('\\', '/');
  const remote = slash(join(dir, 'remote.git'));
  const state = slash(join(dir, 'state'));
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  git('init', '--quiet', '--bare', remote);
  git('init', '--quiet', state);
  git('-C', state, 'remote', 'add', 'origin', remote);
  const output = slash(join(dir, 'output'));
  const loop = async (extra = {}) => {
    const vars = { ...env, STATE_FILE: `${state}/state.json`, GITHUB_OUTPUT: output, SAVE_WAITS: '0' };
    delete vars.GITHUB_SHA;
    Object.assign(vars, { INTERVAL_SECONDS: '1', LOOP_SECONDS: '3' }, extra);
    const cwd = fileURLToPath(new URL('..', import.meta.url));
    try {
      const { stdout } = await run('bash', ['.github/run-loop.sh'], { cwd, env: vars, timeout: 60_000 });
      return { code: 0, stdout };
    } catch (error) {
      return { code: error.code, stdout: error.stdout };
    }
  };
  const saved = () => JSON.parse(git('-C', remote, 'show', 'state:state.json'));
  const outputs = () => (existsSync(output) ? readFileSync(output, 'utf8') : '');
  const finished = () => outputs().includes('finished=true');
  const unsent = () => outputs().includes('unsent=true');
  const checks = (stdout) => stdout.match(/checked epoch/g)?.length ?? 0;
  // A commit on main, made from a repository of its own.
  const other = slash(join(dir, 'main'));
  git('init', '--quiet', other);
  const moveMain = () => {
    git('-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'main');
    git('-C', other, 'push', '--quiet', '--force', remote, 'HEAD:refs/heads/main');
    return git('-C', other, 'rev-parse', 'HEAD');
  };
  // Ends the loop after a given number of checks by moving main, so that nothing depends on timing.
  const endAfter = (count, each) => {
    const GITHUB_SHA = moveMain();
    world.onBlockRead = (n) => {
      each?.(n);
      if (n === count) moveMain();
    };
    return { GITHUB_SHA, INTERVAL_SECONDS: '0', LOOP_SECONDS: '600' };
  };
  return { world, loop, saved, outputs, finished, unsent, checks, git, remote, state, dir, moveMain, endAfter };
}

// Git Bash is needed on Windows; the workflow itself runs on Linux.
const noBash = { skip: process.platform === 'win32' && !process.env.MSYSTEM };

test('the loop checks repeatedly, posts once and saves to the state branch', noBash, async (t) => {
  const { world, loop, saved, finished, checks, endAfter } = await loopHarness(t);
  const result = await loop(endAfter(3));
  assert.equal(result.code, 0, result.stdout);
  assert.equal(checks(result.stdout), 3, result.stdout);
  assert.equal(world.sent.length, 1);
  assert.deepEqual(saved().pending, []);
  assert.ok(finished());
});

test('the loop posts nothing while the state cannot be saved', noBash, async (t) => {
  const { world, loop, finished, git, state } = await loopHarness(t);
  git('-C', state, 'remote', 'set-url', 'origin', `${state}/no-such-remote`);
  const result = await loop({ INTERVAL_SECONDS: '0', LOOP_SECONDS: '600' });
  assert.equal(result.code, 1);
  assert.equal(world.sent.length, 0);
  assert.ok(finished()); // six failures in a row end the run early and hand over
});

test('the loop gives up on this machine after six failed checks in a row', noBash, async (t) => {
  const { world, loop, finished } = await loopHarness(t);
  world.rpcFail = true;
  const result = await loop({ INTERVAL_SECONDS: '0', LOOP_SECONDS: '600' });
  assert.equal(result.code, 1);
  assert.equal(result.stdout.match(/poll failed/g).length, 6);
  assert.ok(finished());
});

test('the loop hands over early once main has moved on', noBash, async (t) => {
  const { loop, checks, finished, moveMain } = await loopHarness(t);
  moveMain();
  const result = await loop({ GITHUB_SHA: 'an-older-commit', LOOP_SECONDS: '600' });
  assert.equal(result.code, 0, result.stdout);
  assert.equal(checks(result.stdout), 1);
  assert.ok(finished());
});

test('the loop stays on while main is where the run started', noBash, async (t) => {
  const { loop, checks, endAfter } = await loopHarness(t);
  const result = await loop(endAfter(3));
  assert.equal(result.code, 0, result.stdout);
  assert.equal(checks(result.stdout), 3, result.stdout);
});

test('a dropped message marks the run as failed even though later checks pass', noBash, async (t) => {
  const { world, loop, finished, unsent, checks, endAfter } = await loopHarness(t);
  world.telegramError = { ok: false, error_code: 400, description: "Bad Request: can't parse entities" };
  const result = await loop(endAfter(2));
  assert.equal(checks(result.stdout), 2, result.stdout);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::error::/);
  assert.ok(finished());
  assert.ok(unsent());
});

test('a check that hangs is cut off and counts as failed', noBash, async (t) => {
  const { world, loop, finished } = await loopHarness(t);
  world.rpcHang = true;
  const started = Date.now();
  const result = await loop({ STEP_SECONDS: '2', INTERVAL_SECONDS: '0', LOOP_SECONDS: '0' });
  assert.equal(result.code, 1);
  assert.match(result.stdout, /::warning::/);
  assert.ok(Date.now() - started < 15_000, 'the request alone would take 20 s to give up');
  assert.ok(finished());
});

test('retry.sh tries a failing command again', noBash, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vab-retry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const count = join(dir, 'count').replaceAll('\\', '/');
  const script = fileURLToPath(new URL('../.github/retry.sh', import.meta.url)).replaceAll('\\', '/');
  const flaky = (succeedOn) => ['bash', '-c', `echo x >> '${count}'; [ $(wc -l < '${count}') -ge ${succeedOn} ]`];
  const env = { ...process.env, RETRY_WAITS: '0 0' };
  await run('bash', [script, ...flaky(3)], { env });
  assert.equal(readFileSync(count, 'utf8').split('x').length - 1, 3);
  rmSync(count);
  await assert.rejects(run('bash', [script, ...flaky(4)], { env }));
  assert.equal(readFileSync(count, 'utf8').split('x').length - 1, 3);
});

// LOOP_SECONDS=0 means exactly one check, so nothing a later check does can hide a mistake.
test('one check leaves nothing pending on the state branch', noBash, async (t) => {
  const { world, loop, saved, checks } = await loopHarness(t);
  const result = await loop({ LOOP_SECONDS: '0' });
  assert.equal(checks(result.stdout), 1);
  assert.equal(world.sent.length, 1);
  assert.deepEqual(saved().pending, []);
});

test('messages left over still go out when the check fails', noBash, async (t) => {
  const { world, loop, saved } = await loopHarness(t);
  world.telegramError = { ok: false, error_code: 403, description: 'no rights' };
  await loop({ LOOP_SECONDS: '0' });
  assert.equal(saved().pending.length, 1);
  Object.assign(world, { telegramError: null, rpcFail: true });
  // the second run starts from the same worktree, as a later check would
  const result = await loop({ LOOP_SECONDS: '0' });
  assert.equal(result.code, 1);
  assert.equal(world.sent.length, 1);
  assert.deepEqual(saved().pending, []);
});

test('a good check starts the count of failures again', noBash, async (t) => {
  const { world, loop, checks, endAfter } = await loopHarness(t);
  // five failures, a success, five failures, a success; then main moves and ends the loop
  const result = await loop(endAfter(12, (n) => (world.rpcFail = n % 6 !== 0)));
  assert.equal(result.stdout.match(/poll failed/g).length, 10, result.stdout);
  assert.equal(checks(result.stdout), 2);
  assert.equal(result.code, 0);
});

test('the loop hands over at once when someone else has changed the state', noBash, async (t) => {
  const { world, loop, finished, outputs, git, remote, dir } = await loopHarness(t);
  const other = join(dir, 'other').replaceAll('\\', '/');
  world.onBlockRead = (n) => {
    if (n !== 1) return;
    git('init', '--quiet', other);
    git('-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '--allow-empty', '-m', 'by hand');
    git('-C', other, 'push', '--quiet', remote, 'HEAD:refs/heads/state');
  };
  const started = Date.now();
  const result = await loop({ INTERVAL_SECONDS: '0', LOOP_SECONDS: '600', SAVE_WAITS: '60' });
  assert.ok(Date.now() - started < 30_000, 'a push that can never succeed is not retried');
  // the workflow skips its last save on this, which could only be refused
  assert.ok(outputs().includes('state_moved=true'));
  assert.equal(result.code, 0, result.stdout); // someone's edit is not a failure
  assert.match(result.stdout, /::notice::/);
  assert.equal(world.blockReads, 1);
  assert.equal(world.sent.length, 0);
  assert.ok(finished());
});

test('a failed run opens one issue, notes it at most daily, and always notes a lost alert', noBash, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vab-gh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const slash = (path) => path.replaceAll('\\', '/');
  const calls = slash(join(dir, 'calls'));
  // a stand-in for gh: records what it is asked and answers `issue list` with $FOUND
  writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash\necho "$*" >> '${calls}'\ncase "$*" in *"add-assignee nobody"*) exit 1;; esac\n[ "$2" != list ] || printf '%s' "$FOUND"\n[ "$2" != create ] || echo https://github.test/o/r/issues/9\n`, { mode: 0o755 });
  const script = slash(fileURLToPath(new URL('../.github/report-failure.sh', import.meta.url)));
  const report = async (found, assignee = 'someone', unsent = '') => {
    rmSync(calls, { force: true });
    const env = { ...process.env, FOUND: found, ASSIGNEE: assignee, UNSENT: unsent, GITHUB_SERVER_URL: 'https://github.test', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '7' };
    await run('bash', ['-c', `PATH="$(cd '${slash(dir)}' && pwd):$PATH" bash '${script}'`], { env });
    return readFileSync(calls, 'utf8');
  };
  const opened = await report('');
  assert.match(opened, /^issue create --repo o\/r --title [^\n]*run failed --body A run [^\n]*actions\/runs\/7$/m);
  assert.match(opened, /^issue edit https:\/\/github\.test\/o\/r\/issues\/9 --add-assignee someone$/m);
  assert.doesNotMatch(await report('', ''), /add-assignee/);
  assert.match(await report('', 'someone', 'true'), /--body An alert was dropped or did not reach Telegram/);
  assert.doesNotMatch(await report('12 3600'), /^issue (create|comment)/m);
  assert.match(await report('12 90000'), /^issue comment 12 /m);
  assert.match(await report('12 3600', 'someone', 'true'), /^issue comment 12 .*did not reach Telegram/m);
  // an assignee GitHub refuses (the stand-in refuses "nobody") still leaves one issue
  const refused = await report('', 'nobody');
  assert.equal(refused.match(/^issue create /gm).length, 1);
  assert.match(refused, /author\.login == "app\/github-actions"/);
});
