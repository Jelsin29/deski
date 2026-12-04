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

interface OpenList {
  tag: ListTag;
  items: string[];
}

function listTagOf(line: string): ListTag | null {
  if (UNORDERED_ITEM.test(line)) return 'ul';
  if (ORDERED_ITEM.test(line)) return 'ol';
  return null;
}

/** Renders one blank-line separated block, line by line. */
function renderBlock(block: string): string {
  const html: string[] = [];
  let paragraph: string[] = [];
  // Annotated via `as` so TypeScript does not narrow it to null; the flush helpers reassign it.
  let list = null as OpenList | null;

  const flushParagraph = (): void => {
    if (paragraph.length > 0) html.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = (): void => {
    if (list) {
      const items = list.items.map((item) => `<li>${renderInline(item)}</li>`).join('');
      html.push(`<${list.tag}>${items}</${list.tag}>`);
    }
    list = null;
  };

  for (const line of block.split('\n')) {
    const tag = listTagOf(line);
    if (tag) {
      flushParagraph();
      if (list?.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push(line.replace(tag === 'ul' ? UNORDERED_ITEM : ORDERED_ITEM, ''));
      continue;
    }

    flushList();
    let hashes = 0;
    while (line[hashes] === '#' && hashes < 4) hashes++;
    if (hashes >= 1 && hashes <= 3 && (line[hashes] === ' ' || line[hashes] === '\t')) {
      flushParagraph();
      const level = hashes + 2; // # → h3, keeps replies below page titles
      html.push(`<h${level}>${renderInline(line.slice(hashes).trimStart())}</h${level}>`);
    } else {
      paragraph.push(line);
    }
  }
  flushParagraph();
  flushList();
  return html.join('');
}

function renderText(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map(renderBlock)
    .join('');
}

export function renderMarkdown(source: string): string {
  const normalized = source.replace(/\r\n?/g, '\n');
  let html = '';
  let cursor = 0;

  while (cursor < normalized.length) {
    const start = normalized.indexOf('```', cursor);
    if (start === -1) break;
    const openingEnd = normalized.indexOf('\n', start + 3);
    if (openingEnd === -1) break;
    const closingStart = normalized.indexOf('```', openingEnd + 1);
    const contentEnd = closingStart === -1 ? normalized.length : closingStart;
    const content = normalized.slice(openingEnd + 1, contentEnd);
    html += renderText(normalized.slice(cursor, start));
    html += `<pre><code>${escapeHtml(content.replace(/\n$/, ''))}</code></pre>`;
    cursor = closingStart === -1 ? normalized.length : closingStart + 3;
  }
  return html + renderText(normalized.slice(cursor));
}
