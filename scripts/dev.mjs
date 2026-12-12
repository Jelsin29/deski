import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { constants } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { backend, root, uvEnv, execute, reportError, taskkillTree } from './process.mjs';

// POSIX process groups include npm/uv descendants, not just their wrapper PIDs.
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') console.error(`Tree cleanup failed: ${error.message}`); }
}

// Windows has no killpg: taskkill /T /F terminates the owned process tree.
function stopTree(child, signal, { windows, killTree }) {
  if (!child.pid) return Promise.resolve();
  if (windows) return killTree(child.pid);
  signalGroup(child.pid, signal);
  return Promise.resolve();
}

const exitCodeOf = (code, signal) => code ?? (128 + (constants.signals[signal] ?? 1));

const hasExited = child => child.exitCode !== null || child.signalCode !== null || !child.pid;

const waitForExit = child => hasExited(child) ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve));

// Windows runs the command under a wrapper that keeps a live tree root; POSIX
// runs it directly in its own process group.
function spawnCommand(command, windows) {
  const base = { cwd: command.cwd, env: command.env ?? process.env, shell: false };
  if (windows) {
    return spawn(process.execPath, [path.join(root, 'scripts/windows-child.mjs')],
      { ...base, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  }
  return spawn(command.command, command.args, { ...base, detached: true, stdio: 'inherit' });
}

// `killTree` replaces taskkill and `signals` replaces `process` so tests can
// drive the Windows branch and interrupts without OS side effects.
export async function runDevelopment(commands, {
  platform = process.platform, signals = process, graceMs = 500, killTree = taskkillTree,
} = {}) {
  const windows = platform === 'win32';
  const stop = (child, signal) => stopTree(child, signal, { windows, killTree });
  const children = [];
  let stopping = false;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const shutdown = async code => {
    if (stopping) return;
    stopping = true;
    await Promise.all(children.map(child => stop(child, 'SIGTERM')));
    // Keep group IDs even after wrapper exit: descendants may ignore SIGTERM.
    if (!windows) {
      await new Promise(resolve => setTimeout(resolve, graceMs));
      await Promise.all(children.map(child => stop(child, 'SIGKILL')));
    }
    await Promise.all(children.map(waitForExit));
    finish(code);
  };
  const onInterrupt = () => { void shutdown(130); };
  const onTerminate = () => { void shutdown(143); };

  const watchWindowsWrapper = (child, command) => {
    child.once('spawn', () => child.send({ command: command.command, args: command.args }));
    child.on('message', message => {
      if (message.error) {
        console.error(`Unable to start ${command.name}: ${message.error}`);
        void shutdown(1);
      } else {
        void shutdown(exitCodeOf(message.code, message.signal));
      }
    });
  };
  const start = command => {
    const child = spawnCommand(command, windows);
    children.push(child);
    if (windows) watchWindowsWrapper(child, command);
    child.once('error', error => {
      console.error(`Unable to start ${command.name}: ${error.message}`);
      void shutdown(1);
    });
    child.once('exit', (code, signal) => { void shutdown(exitCodeOf(code, signal)); });
    return child;
  };
  // Catch spawn errors before attempting another command; no shell wrappers.
  const untilStarted = (child, command) => new Promise(resolve => {
    child.once('spawn', () => {
      console.log(`${command.name} started (PID ${child.pid}).`);
      resolve();
    });
    child.once('error', resolve);
  });

  signals.on('SIGINT', onInterrupt);
  signals.on('SIGTERM', onTerminate);
  try {
    for (const command of commands) {
      await untilStarted(start(command), command);
      if (stopping) break;
    }
    return await result;
  } finally {
    signals.off('SIGINT', onInterrupt);
    signals.off('SIGTERM', onTerminate);
  }
}

export function allocateLoopbackPort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // npm's JS entry point avoids npm.cmd / shell quoting on Windows and spaces.
  const npm = process.env.npm_execpath;
  if (!npm) reportError(new Error('Start development with npm run dev (npm_execpath is required).'));
  else {
    // Build the desktop bundle before generating the profile token so build tools never see it.
    await execute(process.execPath, [npm, 'run', 'build'], { cwd: root });
    const port = process.env.DESKI_BACKEND_PORT || String(await allocateLoopbackPort('127.0.0.1'));
    const profileToken = randomBytes(32).toString('base64url');
    process.exitCode = await runDevelopment([
      {
        name: 'backend',
        command: 'uv',
        args: ['run', '--locked', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', port],
        cwd: backend,
        env: { ...uvEnv, DESKI_PROFILE_TOKEN: profileToken },
      },
      {
        name: 'desktop',
        command: process.execPath,
        args: [npm, 'exec', '--workspace', '@deski/desktop', '--', 'electron', '.'],
        cwd: root,
        env: { ...process.env, DESKI_BACKEND_URL: `http://127.0.0.1:${port}`, DESKI_PROFILE_TOKEN: profileToken },
      },
    ]);
  }
}
