import { readdir, readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Node's coverage report lists only the files a test loaded, so a runtime
// source file that no test imports would silently count as covered. This gate
// compares the report against the full inventory in src/.

const root = fileURLToPath(new URL('..', import.meta.url));
const RUNTIME_SOURCE = /\.c?ts$/;
const TYPE_ONLY = /\.d\.c?ts$/;

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, `${entry.parentPath}${sep}${entry.name}`).split(sep).join('/'));
}

export function findMissing(inventory, lcov) {
  const reported = new Set(
    lcov.split('\n').filter((line) => line.startsWith('SF:')).map((line) => line.slice(3).split(sep).join('/')),
  );
  return inventory.filter((file) => ![...reported].some((path) => path === file || path.endsWith(`/${file}`)));
}

export async function main(lcovPath = new URL('../lcov.info', import.meta.url)) {
  const inventory = (await listFiles(`${root}src`)).filter(
    (file) => RUNTIME_SOURCE.test(file) && !TYPE_ONLY.test(file),
  );
  const missing = findMissing(inventory, await readFile(lcovPath, 'utf8'));
  if (missing.length > 0) {
    console.error(`Runtime source files missing from the coverage report:\n  ${missing.join('\n  ')}`);
    return 1;
  }
  console.log(`Coverage inventory: all ${inventory.length} runtime source files are in the report.`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
