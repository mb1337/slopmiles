import { Fragment, useMemo, type ReactNode } from 'react';

interface MarkdownContentProps {
  content: string;
  className?: string;
  variant?: 'compact' | 'article';
}

// Coach citations can include external links. Leave images and non-web URLs as text.
// URLs may contain one level of balanced parentheses (e.g. Wikipedia article links).
const WEB_LINK =
  /(?<!!)\[(?<label>[^\[\]\n]+)\]\((?<href>https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)/;
// Code spans and links are resolved before emphasis so a stray * or _ cannot split them.
const ATOM_RE = new RegExp('`(?<code>[^`]+)`|' + WEB_LINK.source, 'g');
const EMPHASIS_PATTERN =
  '\\*\\*[^*\\n]+?\\*\\*|__[^_\\n]+?__|\\*(?!\\s)[^*\\n]+?(?<!\\s)\\*|(?<![a-zA-Z0-9])_(?!\\s)[^_\\n]+?(?<!\\s)_(?![a-zA-Z0-9])';
const PLACEHOLDER_RE = /\uE000(\d+)\uE001/g;

type Atom = { kind: 'code'; text: string } | { kind: 'link'; label: string; href: string };

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  if (!text) return [text];

  const atoms: Atom[] = [];
  const masked = text.replace(/[\uE000\uE001]/g, '').replace(ATOM_RE, (...args) => {
    const groups = args[args.length - 1] as Record<string, string | undefined>;
    atoms.push(
      groups.code !== undefined
        ? { kind: 'code', text: groups.code }
        : { kind: 'link', label: groups.label ?? '', href: groups.href ?? '' }
    );
    return `\uE000${atoms.length - 1}\uE001`;
  });

  return renderEmphasis(masked, atoms, keyPrefix, 0);
}

function renderAtoms(text: string, atoms: Atom[], keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const atom = atoms[Number(match[1])];
    const key = `${keyPrefix}-a${match.index}`;
    if (atom.kind === 'code') {
      nodes.push(
        <code
          key={key}
          className="rounded bg-black/[0.06] px-1 py-0.5 font-mono-num text-[0.9em] dark:bg-white/[0.1]"
        >
          {atom.text}
        </code>
      );
    } else {
      nodes.push(
        <a
          key={key}
          href={atom.href}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-slop-accent underline underline-offset-2"
        >
          {renderInline(atom.label, `${key}l`)}
        </a>
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function renderEmphasis(text: string, atoms: Atom[], keyPrefix: string, depth: number): ReactNode[] {
  if (depth > 6) return renderAtoms(text, atoms, keyPrefix);

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;

  const re = new RegExp(EMPHASIS_PATTERN, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(...renderAtoms(text.slice(lastIndex, match.index), atoms, `${keyPrefix}-t${tokenIdx}`));
    }

    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push(
        <strong key={key} className="font-bold text-slop-ink">
          {renderEmphasis(token.slice(2, -2), atoms, `${key}b`, depth + 1)}
        </strong>
      );
    } else {
      nodes.push(
        <em key={key} className="italic">
          {renderEmphasis(token.slice(1, -1), atoms, `${key}i`, depth + 1)}
        </em>
      );
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderAtoms(text.slice(lastIndex), atoms, `${keyPrefix}-t${tokenIdx}`));
  }

  return nodes;
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; start: number; items: string[] }
  | { type: 'paragraph'; lines: string[] };

const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const HR_RE = /^(?:[-*_]\s*){3,}$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const UL_ITEM_RE = /^\s*(?:[-*•])\s+(.+)$/;
const OL_ITEM_RE = /^\s*(\d{1,9})[.)]\s+(.+)$/;
const TABLE_SEP_RE = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx].trim();
  const sep = lines[idx + 1].trim();
  return header.includes('|') && TABLE_SEP_RE.test(sep);
}

function parseBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const startIdx = i;
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const m = lines[i].trim().match(BLOCKQUOTE_RE);
        if (!m) break;
        if (m[1].trim()) quoteLines.push(m[1].trim());
        i++;
      }
      if (quoteLines.length > 0) {
        blocks.push({ type: 'blockquote', lines: quoteLines });
      }
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length) {
        const curTrimmed = lines[i].trim();
        if (!curTrimmed || !curTrimmed.includes('|')) break;
        rows.push(splitTableRow(curTrimmed));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(UL_ITEM_RE);
        if (!m) break;
        items.push(m[1].trim());
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    const orderedItem = line.match(OL_ITEM_RE);
    if (orderedItem) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(OL_ITEM_RE);
        if (!m) break;
        items.push(m[2].trim());
        i++;
      }
      blocks.push({ type: 'ol', start: Number(orderedItem[1]), items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrimmed = cur.trim();
      if (
        !curTrimmed ||
        HR_RE.test(curTrimmed) ||
        HEADING_RE.test(curTrimmed) ||
        BLOCKQUOTE_RE.test(curTrimmed) ||
        isTableStart(lines, i) ||
        UL_ITEM_RE.test(cur) ||
        OL_ITEM_RE.test(cur)
      ) {
        break;
      }
      paraLines.push(curTrimmed);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    }
    if (i === startIdx) {
      i++;
    }
  }

  return blocks;
}

export function MarkdownContent({
  content,
  className = '',
  variant = 'compact',
}: MarkdownContentProps) {
  const trimmed = typeof content === 'string' ? content.trim() : '';
  const blocks = useMemo(() => (trimmed ? parseBlocks(trimmed) : []), [trimmed]);
  if (blocks.length === 0) return null;

  const isArticle = variant === 'article';

  return (
    <div
      className={`${isArticle ? 'slop-prose space-y-3' : 'space-y-1.5'} break-words ${className}`}
    >
      {blocks.map((block, idx) => {
        if (block.type === 'hr') {
          return <hr key={idx} className="my-3 border-black/[0.08] dark:border-white/[0.1]" />;
        }

        if (block.type === 'heading') {
          if (!isArticle) {
            return (
              <div
                key={idx}
                className={
                  block.level <= 2
                    ? 'font-display pt-2 font-bold text-slop-ink first:pt-0'
                    : 'pt-1.5 font-bold text-slop-ink first:pt-0'
                }
              >
                {renderInline(block.text, `h${idx}`)}
              </div>
            );
          }

          if (block.level === 1) {
            return (
              <h2
                key={idx}
                className="font-display text-xl font-bold leading-snug text-slop-ink first:mt-0 sm:text-2xl"
              >
                {renderInline(block.text, `h${idx}`)}
              </h2>
            );
          }
          if (block.level === 2) {
            return (
              <h3
                key={idx}
                className="font-display pt-2 text-base font-bold leading-snug text-slop-ink first:pt-0 sm:text-lg"
              >
                {renderInline(block.text, `h${idx}`)}
              </h3>
            );
          }
          return (
            <h4
              key={idx}
              className="font-display pt-1 text-sm font-bold leading-snug text-slop-ink first:pt-0 sm:text-[15px]"
            >
              {renderInline(block.text, `h${idx}`)}
            </h4>
          );
        }

        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-slop-accent/60 pl-3.5 text-stone-600 italic dark:text-stone-400"
            >
              {block.lines.map((line, lineIdx) => (
                <Fragment key={lineIdx}>
                  {lineIdx > 0 && <br />}
                  {renderInline(line, `bq${idx}-${lineIdx}`)}
                </Fragment>
              ))}
            </blockquote>
          );
        }

        if (block.type === 'table') {
          return (
            <div
              key={idx}
              tabIndex={0}
              role="region"
              aria-label="Data table"
              className="overflow-x-auto border-y border-black/[0.08] dark:border-white/[0.1]"
            >
              <table className="w-full border-collapse text-left text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-black/[0.08] bg-slop-panel/60 dark:border-white/[0.1]">
                    {block.headers.map((header, hIdx) => (
                      <th key={hIdx} scope="col" className="px-3 py-2 font-bold text-slop-ink">
                        {renderInline(header, `th${idx}-${hIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className="border-b border-black/[0.05] last:border-b-0 dark:border-white/[0.06]"
                    >
                      {block.headers.map((_, cIdx) => (
                        <td key={cIdx} className="px-3 py-2 text-stone-700 dark:text-stone-300">
                          {renderInline(row[cIdx] ?? '', `td${idx}-${rIdx}-${cIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul
              key={idx}
              className={`list-disc ${isArticle ? 'space-y-1.5 pl-5 leading-relaxed' : 'space-y-1 pl-4'} marker:text-current/55`}
            >
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInline(item, `ul${idx}-${itemIdx}`)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol
              key={idx}
              start={block.start}
              className={`list-decimal ${isArticle ? 'space-y-1.5 pl-5 leading-relaxed' : 'space-y-1 pl-4'} marker:font-semibold marker:text-current/60`}
            >
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInline(item, `ol${idx}-${itemIdx}`)}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={idx} className={isArticle ? 'leading-relaxed' : undefined}>
            {block.lines.map((line, lineIdx) => (
              <Fragment key={lineIdx}>
                {lineIdx > 0 && <br />}
                {renderInline(line, `p${idx}-${lineIdx}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
