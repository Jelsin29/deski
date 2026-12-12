// A deliberately small Markdown subset for assistant replies: paragraphs,
// headings, lists, fenced code, inline code, bold and italic.
// All text is HTML-escaped before any markup is added, so the result is safe
// to assign to innerHTML.

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const UNORDERED_ITEM = /^\s*[-*]\s+/;
const ORDERED_ITEM = /^\s*\d+[.)]\s+/;
// One to three hashes then a space or tab; `####` and `#text` stay paragraphs.
const HEADING = /^(#{1,3})[ \t]\s*/;

function renderInline(text: string): string {
  // Odd segments are inside backticks and must stay literal.
  return text
    .split('`')
    .map((segment, index) => {
      const escaped = escapeHtml(segment);
      if (index % 2 === 1) return `<code>${escaped}</code>`;
      return escaped
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, '$1<em>$2</em>');
    })
    .join('');
}

type ListTag = 'ul' | 'ol';

interface ListItem {
  tag: ListTag;
  text: string;
}

interface Heading {
  level: number;
  text: string;
}

type Segment =
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'list'; tag: ListTag; items: string[] }
  | { kind: 'heading'; level: number; text: string };

function listItemOf(line: string): ListItem | null {
  if (UNORDERED_ITEM.test(line)) return { tag: 'ul', text: line.replace(UNORDERED_ITEM, '') };
  if (ORDERED_ITEM.test(line)) return { tag: 'ol', text: line.replace(ORDERED_ITEM, '') };
  return null;
}

function headingOf(line: string): Heading | null {
  const match = HEADING.exec(line);
  if (!match) return null;
  // # → h3, keeps replies below page titles
  return { level: match[1]!.length + 2, text: line.slice(match[0].length) };
}

/** Groups the lines of one block into paragraphs, lists and headings. */
function segmentsOf(block: string): Segment[] {
  const segments: Segment[] = [];
  for (const line of block.split('\n')) {
    const last = segments.at(-1);
    const item = listItemOf(line);
    const heading = item ? null : headingOf(line);
    if (item) {
      if (last?.kind === 'list' && last.tag === item.tag) last.items.push(item.text);
      else segments.push({ kind: 'list', tag: item.tag, items: [item.text] });
    } else if (heading) {
      segments.push({ kind: 'heading', ...heading });
    } else if (last?.kind === 'paragraph') {
      last.lines.push(line);
    } else {
      segments.push({ kind: 'paragraph', lines: [line] });
    }
  }
  return segments;
}

function renderSegment(segment: Segment): string {
  switch (segment.kind) {
    case 'paragraph':
      return `<p>${segment.lines.map(renderInline).join('<br>')}</p>`;
    case 'list': {
      const items = segment.items.map((item) => `<li>${renderInline(item)}</li>`).join('');
      return `<${segment.tag}>${items}</${segment.tag}>`;
    }
    case 'heading':
      return `<h${segment.level}>${renderInline(segment.text)}</h${segment.level}>`;
  }
}

/** Renders one blank-line separated block. */
function renderBlock(block: string): string {
  return segmentsOf(block).map(renderSegment).join('');
}

function renderText(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map(renderBlock)
    .join('');
}

type Piece = { kind: 'text' | 'code'; text: string };

/** Splits the source into prose and fenced code; an unclosed fence runs to the end. */
function* splitFences(source: string): Generator<Piece> {
  let cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf('```', cursor);
    if (start === -1) break;
    const openingEnd = source.indexOf('\n', start + 3);
    if (openingEnd === -1) break;
    const closingStart = source.indexOf('```', openingEnd + 1);
    const closed = closingStart !== -1;
    yield { kind: 'text', text: source.slice(cursor, start) };
    yield { kind: 'code', text: source.slice(openingEnd + 1, closed ? closingStart : source.length) };
    cursor = closed ? closingStart + 3 : source.length;
  }
  yield { kind: 'text', text: source.slice(cursor) };
}

export function renderMarkdown(source: string): string {
  const normalized = source.replace(/\r\n?/g, '\n');
  return [...splitFences(normalized)]
    .map(({ kind, text }) =>
      kind === 'text' ? renderText(text) : `<pre><code>${escapeHtml(text.replace(/\n$/, ''))}</code></pre>`)
    .join('');
}
