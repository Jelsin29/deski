import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build, parseVerifyFlag } from '../build-backend.mjs';
import { allocateLoopbackPort, runDevelopment } from '../dev.mjs';
import { parseCliArgs } from '../gen-types.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const node = process.execPath;
const env = { ...process.env, UV_PYTHON_DOWNLOADS: 'never', UV_CACHE_DIR: path.join(root, 'scripts/.cache/uv') };

function run(args) {
  return spawnSync(node, args, { cwd: root, env, encoding: 'utf8', timeout: 120000 });
}
async function scratch(t) {
  await mkdir(path.join(root, 'scripts/.test-output'), { recursive: true });
  const dir = await mkdtemp(path.join(root, 'scripts/.test-output/case with spaces-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
function success(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.signal, null);
}
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('gen-types parses defaults, --check and --output', () => {
  assert.deepEqual(parseCliArgs([]), { check: false, output: path.join(root, 'packages/api-types/index.d.ts') });
  assert.equal(parseCliArgs(['--check']).check, true);
  assert.equal(parseCliArgs(['--output', 'out.d.ts']).output, path.resolve('out.d.ts'));
});

test('gen-types rejects unknown flags and --output without a value with usage', () => {
  assert.throws(() => parseCliArgs(['--bogus']), /^Error: Usage: node scripts\/gen-types\.mjs/);
  assert.throws(() => parseCliArgs(['--output']), /Usage: node scripts\/gen-types\.mjs/);
});

test('build-backend parses --verify and rejects anything else with usage', () => {
  assert.equal(parseVerifyFlag([]), false);
  assert.equal(parseVerifyFlag(['--verify']), true);
  assert.throws(() => parseVerifyFlag(['--bogus']), /Usage: node scripts\/build-backend\.mjs/);
  assert.throws(() => parseVerifyFlag(['--verify', '--verify']), /Usage: node scripts\/build-backend\.mjs/);
});

test('build-backend validates arguments before building anything', async () => {
  await assert.rejects(build(['--bogus']), /Usage: node scripts\/build-backend\.mjs/);
});

test('generation uses public OpenAPI, is deterministic, and stale check never overwrites', async t => {
  const dir = await scratch(t);
  const output = path.join(dir, 'contract.d.ts');
  const first = run(['scripts/gen-types.mjs', '--output', output]);
  success(first);
  assert.equal(first.stderr, '');
  const original = await readFile(output, 'utf8');
  for (const route of ['health', 'chat', 'documents', 'settings', 'tokens/{provider}']) {
    assert.ok(original.includes(`/api/v1/${route}`), route);
  }
  success(run(['scripts/gen-types.mjs', '--output', output]));
  assert.equal(await readFile(output, 'utf8'), original);
  const fresh = run(['scripts/gen-types.mjs', '--check', '--output', output]);
  success(fresh);
  assert.equal(fresh.stderr, '');
  await writeFile(output, 'stale\n');
  const stale = run(['scripts/gen-types.mjs', '--check', '--output', output]);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /stale/i);
  assert.equal(await readFile(output, 'utf8'), 'stale\n', 'file not overwritten when stale');
});

function startFixture(mode, dir) {
  const child = spawn(node, ['scripts/test/fixtures/dev-runner.mjs', mode, dir], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const fixture = { child, stdout: '', stderr: '' };
  child.stdout.on('data', data => { fixture.stdout += data; });
  child.stderr.on('data', data => { fixture.stderr += data; });
  fixture.exited = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
  fixture.ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('fixture never ready')), 10000);
    child.stdout.on('data', () => {
      if (fixture.stdout.includes('READY')) { clearTimeout(timeout); resolve(); }
    });
  });
  fixture.ready.catch(() => {});
  return fixture;
}

async function assertNoLingeringPids(dir, stdout, { allowNone = false } = {}) {
  const recorded = await readFile(path.join(dir, 'pids'), 'utf8').catch(error => {
    if (error.code === 'ENOENT' && allowNone) return '';
    throw error;
  });
  const pids = [...recorded.trim().split('\n').filter(Boolean).map(Number),
    ...Array.from(stdout.matchAll(/PID (\d+)/g), match => Number(match[1]))];
  assert.ok(pids.length >= 1);
  for (const pid of pids) assert.equal(isAlive(pid), false, `lingering PID ${pid}`);
}

async function lifecycle(t, mode, expected, { interrupt = false } = {}) {
  const dir = await scratch(t);
  const fixture = startFixture(mode, dir);
  if (interrupt) {
    await fixture.ready;
    // Node's Windows child.kill('SIGINT') force-terminates rather than delivering
    // a console event. Inject that event there; POSIX exercises the real signal.
    if (process.platform === 'win32') fixture.child.send('interrupt');
    else fixture.child.kill('SIGINT');
  }
  assert.deepEqual(await fixture.exited, { code: expected, signal: null }, fixture.stderr);
  if (mode === 'spawn-error') assert.match(fixture.stderr, /Unable to start missing:/);
  else assert.equal(fixture.stderr, '');
  await assertNoLingeringPids(dir, fixture.stdout, { allowNone: mode === 'spawn-error' });
  return fixture.stdout;
}
test('nonzero child exit propagates and kills sibling plus grandchild', { timeout: 20000 }, async t => {
  assert.match(await lifecycle(t, 'failure', 7), /READY/);
});
test('spawn failure exits 1 and cleans already-started sibling', { timeout: 20000 }, async t => {
  await lifecycle(t, 'spawn-error', 1);
});
test('Ctrl-C exits 130 and cleans process trees', { timeout: 20000 }, async t => {
  await lifecycle(t, 'wait', 130, { interrupt: true });
});
test('normal child exit stops sibling without fabricating a failure', { timeout: 20000 }, async t => {
  await lifecycle(t, 'success', 0);
});

// Windows branch, driven with an injected platform. The recorder stands in for
// taskkill (absent off Windows): it notes whether the wrapper was still alive
// when asked to kill its tree, then ends it so nothing lingers.
function windowsRun(t, commands) {
  const killed = [];
  const logs = t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  const killTree = async pid => {
    killed.push({ pid, alive: isAlive(pid) });
    process.kill(pid, 'SIGKILL');
  };
  const done = runDevelopment(commands, { platform: 'win32', signals: new EventEmitter(), killTree });
  return { done, killed, errors, logs };
}

test('Windows wrapper keeps a live tree root after the command exits', { timeout: 10000 }, async t => {
  const { done, killed } = windowsRun(t, [{ name: 'quick', command: node, args: ['-e', 'process.exit(7)'], cwd: root }]);
  assert.equal(await done, 7);
  assert.equal(killed.length, 1);
  assert.equal(killed[0].alive, true);
});

test('Windows wrapper reports a missing command and still has a live tree root', { timeout: 10000 }, async t => {
  const { done, killed, errors } = windowsRun(t, [
    { name: 'ghost', command: 'deski-deliberately-missing-command', args: [], cwd: root },
  ]);
  assert.equal(await done, 1);
  assert.match(errors.mock.calls[0].arguments[0], /Unable to start ghost: .*ENOENT/);
  assert.equal(killed[0].alive, true);
});

test('allocateLoopbackPort yields a valid ephemeral TCP port', async () => {
  const port = await allocateLoopbackPort('127.0.0.1');
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
});

test('wheel contains only app modules/metadata and installed health works outside source', { timeout: 120000 }, () => {
  const result = run(['scripts/build-backend.mjs', '--verify']);
  success(result);
  assert.match(result.stdout, /Installed wheel health verified: 200/);
});
