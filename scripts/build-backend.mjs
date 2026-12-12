import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { backend, root, uvEnv, execute, reportError } from './process.mjs';

const USAGE = 'Usage: node scripts/build-backend.mjs [--verify]';

export function parseVerifyFlag(args) {
  if (args.some(arg => arg !== '--verify') || args.length > 1) throw new Error(USAGE);
  return args.includes('--verify');
}

function buildWheel(output) {
  return execute('uv', ['build', '--wheel', '--out-dir', output], { cwd: backend, env: uvEnv });
}

async function verifyInstalledWheel(wheel) {
  // A fresh directory plus -I prevents the source checkout shadowing the wheel.
  const scratch = path.join(root, 'scripts/.test-output');
  await mkdir(scratch, { recursive: true });
  const cwd = await mkdtemp(path.join(scratch, 'installed wheel-'));
  // Verify the same dependency combination the normal suite locks: export the
  // uv.lock runtime pins (--locked fails on a stale lock) and install the
  // wheel together with those exact versions instead of resolving afresh.
  // Hashes are omitted because the wheel itself is an unhashed local artifact.
  try {
    const lockedRequirements = path.join(cwd, 'locked-requirements.txt');
    await execute('uv', ['export', '--locked', '--no-dev', '--no-emit-project', '--no-hashes',
      '-o', lockedRequirements], { cwd: backend, env: uvEnv });
    await execute('uv', ['run', '--isolated', '--no-project', '--python', '3.12',
      '--with', wheel,
      '--with-requirements', lockedRequirements, 'python', '-I', path.join(root, 'scripts/verify-wheel.py'),
      wheel, backend], { cwd, env: uvEnv });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function build(args = process.argv.slice(2)) {
  const verify = parseVerifyFlag(args);
  const output = path.join(backend, 'dist');
  const wheel = path.join(output, 'deski_backend-0.1.0-py3-none-any.whl');
  await buildWheel(output);
  if (verify) await verifyInstalledWheel(wheel);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  build().catch(reportError);
}
