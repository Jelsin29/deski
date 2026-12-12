import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [role, dir] = process.argv.slice(2);
const pids = path.join(dir, 'pids');
const ready = path.join(dir, 'ready');
if (role === 'tree' || role === 'leaf') {
  appendFileSync(pids, `${process.pid}\n`);
  if (role === 'tree') spawn(process.execPath, [import.meta.filename, 'leaf', dir], { stdio: 'inherit' });
  if (role === 'leaf') {
    console.log('READY');
    writeFileSync(ready, '');
  }
  setInterval(() => {}, 1000);
} else if (role === 'wait') {
  setInterval(() => {}, 1000);
} else {
  // Exit only once the sibling grandchild announced readiness, so cleanup is
  // exercised against a fully started tree.
  const timer = setInterval(() => {
    if (existsSync(ready)) {
      clearInterval(timer);
      process.exit(role === 'failure' ? 7 : 0);
    }
  }, 10);
}
