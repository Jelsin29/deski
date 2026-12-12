// Makes apps/backend/coverage.xml resolvable by SonarQube whether it analyzes
// apps/backend as its own module (paths relative to `app`) or the repository as
// one project (paths relative to `apps/backend/app`): the report lists both.
import { readFile, writeFile } from 'node:fs/promises';

const report = new URL('../apps/backend/coverage.xml', import.meta.url);
const xml = await readFile(report, 'utf8');
const both = '<source>app</source>\n\t\t<source>apps/backend/app</source>';
if (!xml.includes('<source>apps/backend/app</source>')) {
  await writeFile(report, xml.replace('<source>app</source>', both));
}
