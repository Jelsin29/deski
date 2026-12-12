import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const backend = path.join(root, 'apps/backend');
export const uvEnv = {
  ...process.env,
  UV_PYTHON_DOWNLOADS: 'never',
  UV_CACHE_DIR: path.join(root, 'scripts/.cache/uv'),
};

export function execute(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} failed (${signal ?? code})`));
    });
  });
}

export function reportError(error) {
  console.error(error.message);
  process.exitCode = 1;
}

/** Windows has no process groups: taskkill /T /F ends a PID and all its descendants. */
export function taskkillTree(pid, onError = () => {}) {
  return new Promise(resolve => {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { shell: false, stdio: 'ignore' });
    killer.once('error', error => {
      console.error(`Tree cleanup failed: ${error.message}`);
      onError(error);
      resolve();
    });
    killer.once('exit', resolve);
  });
}
