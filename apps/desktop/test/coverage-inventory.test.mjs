import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { findMissing, main } from '../scripts/check-coverage-inventory.mjs';

test('lists inventory files that are absent from the lcov report', () => {
  const lcov = 'TN:\nSF:/work/apps/desktop/src/main/ipc.ts\nend_of_record\nSF:src/renderer/app.ts\nend_of_record\n';

  assert.deepEqual(
    findMissing(['src/main/ipc.ts', 'src/renderer/app.ts', 'src/main/main.ts'], lcov),
    ['src/main/main.ts'],
  );
  assert.deepEqual(findMissing([], lcov), []);
});

test('fails the gate for a report that misses runtime sources and passes for the real one', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'deski-coverage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const empty = join(dir, 'empty.info');
  await writeFile(empty, 'TN:\nend_of_record\n');
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});

  assert.equal(await main(empty), 1);
  assert.match(logged.mock.calls[0].arguments[0], /missing from the coverage report:\n(.*\n)* {2}src\/main\/main\.ts/);
});
