import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';
import { backend, root, uvEnv, reportError } from './process.mjs';

const USAGE = 'Usage: node scripts/gen-types.mjs [--check] [--output FILE]';
const HEADER = '// Generated from app.openapi(); do not edit. Run npm run gen-types.\n';

export function parseCliArgs(args) {
  const options = { check: false, output: path.join(root, 'packages/api-types/index.d.ts') };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--check') options.check = true;
    else if (args[i] === '--output' && args[i + 1]) options.output = path.resolve(args[++i]);
    else throw new Error(USAGE);
  }
  return options;
}

function runExporter() {
  return new Promise((resolve, reject) => {
    const child = spawn('uv', ['run', '--locked', '--quiet', 'python', path.join(root, 'scripts/export-openapi.py')], {
      cwd: backend, env: uvEnv, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) reject(new Error(`OpenAPI export failed (${code}): ${stderr.trim()}`));
      else resolve(stdout);
    });
  });
}

async function exportOpenApiSchema() {
  return JSON.parse(await runExporter());
}

async function renderTypes(schema) {
  return HEADER + astToString(await openapiTS(schema, { alphabetize: true }));
}

async function checkTypes(output, generated) {
  const existing = await readFile(output, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (existing !== generated) throw new Error('API types are stale. Run npm run gen-types.');
  console.log('API types are current.');
}

async function writeTypes(output, generated) {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, generated);
  console.log('Generated API types.');
}

export async function generate(args = process.argv.slice(2)) {
  const { check, output } = parseCliArgs(args);
  const generated = await renderTypes(await exportOpenApiSchema());
  await (check ? checkTypes : writeTypes)(output, generated);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  generate().catch(reportError);
}
