import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createStateFile } from '../src/main/state-file.ts';

function setup({ readError, writeError } = {}) {
  const written = [];
  const errors = [];
  const fs = {
    readFileSync: (path, encoding) => {
      if (readError) throw readError;
      return `read ${path} as ${encoding}`;
    },
    writeFileSync: (path, text, encoding) => {
      if (writeError) throw writeError;
      written.push([path, text, encoding]);
    },
  };
  return { written, errors, file: createStateFile(fs, '/data/dot.json', { error: (...args) => errors.push(args) }) };
}

test('reads the file as UTF-8 text', () => {
  assert.equal(setup().file.read(), 'read /data/dot.json as utf8');
});

test('reads as nothing when the file is missing or unreadable', () => {
  assert.equal(setup({ readError: Object.assign(new Error('missing'), { code: 'ENOENT' }) }).file.read(), undefined);
});

test('writes the text as UTF-8 and says it was saved', () => {
  const { file, written } = setup();

  const saved = file.write('{}');

  assert.deepEqual(written, [['/data/dot.json', '{}', 'utf8']]);
  assert.equal(saved, true);
});

test('reports a failed write, says it was not saved, and carries on', () => {
  const failure = new Error('disk full');
  const { file, errors } = setup({ writeError: failure });

  const saved = file.write('{}');

  assert.equal(saved, false);
  assert.deepEqual(errors, [['Unable to save Deski state:', failure]]);
});
