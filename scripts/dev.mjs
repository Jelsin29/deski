import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { backend, root, uvEnv, reportError, taskkillTree } from './process.mjs';

const isWindows = () => process.platform === 'win32';

// POSIX process groups include npm/uv descendants, not just their wrapper PIDs.
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') console.error(`Tree cleanup failed: ${error.message}`); }
}

// Windows has no killpg: taskkill /T /F terminates the owned process tree.
function stopTree(child, signal) {
  if (!child.pid) return Promise.resolve();
  if (isWindows()) return taskkillTree(child.pid);
  signalGroup(child.pid, signal);
  return Promise.resolve();
}

const exitCodeOf = (code, signal) => code ?? (128 + (constants.signals[signal] ?? 1));

const hasExited = child => child.exitCode !== null || child.signalCode !== null || !child.pid;

const waitForExit = child => hasExited(child) ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve));

// Windows runs the command under a wrapper that keeps a live tree root; POSIX
// runs it directly in its own process group.
function spawnCommand(command) {
  const base = { cwd: command.cwd, env: command.env ?? process.env, shell: false };
  if (isWindows()) {
    return spawn(process.execPath, [path.join(root, 'scripts/windows-child.mjs')],
      { ...base, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  }
  return spawn(command.command, command.args, { ...base, detached: true, stdio: 'inherit' });
}

export async function runDevelopment(commands) {
  const children = [];
  let stopping = false;
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  const shutdown = async code => {
    if (stopping) return;
    stopping = true;
    await Promise.all(children.map(child => stopTree(child, 'SIGTERM')));
    // Keep group IDs even after wrapper exit: descendants may ignore SIGTERM.
    if (!isWindows()) {
      await new Promise(resolve => setTimeout(resolve, 500));
      await Promise.all(children.map(child => stopTree(child, 'SIGKILL')));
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
    const child = spawnCommand(command);
    children.push(child);
    if (isWindows()) watchWindowsWrapper(child, command);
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

  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  try {
    for (const command of commands) {
      await untilStarted(start(command), command);
      if (stopping) break;
    }
    return await result;
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // npm's JS entry point avoids npm.cmd / shell quoting on Windows and spaces.
  const npm = process.env.npm_execpath;
  if (!npm) reportError(new Error('Start development with npm run dev (npm_execpath is required).'));
  else {
    const profileToken = randomBytes(32).toString('base64url');
    process.exitCode = await runDevelopment([
      { name: 'backend', command: 'uv', args: ['run', '--locked', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000'], cwd: backend, env: { ...uvEnv, DESKI_PROFILE_TOKEN: profileToken } },
      { name: 'desktop', command: process.execPath, args: [npm, 'run', 'dev:desktop'], cwd: root, env: { ...process.env, DESKI_PROFILE_TOKEN: profileToken } },
    ]);
  }
}
