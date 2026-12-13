import Link from "next/link";
import type { ReactNode } from "react";

// A deliberately small Markdown renderer for Pronto AI replies: paragraphs,
// "-"/"*"/"1." lists, **bold**, *italic*, `code` and [label](href) links.
// Links render only for portal paths ("/client/..."); anything else, including
// external URLs, shows as plain text. No HTML is ever interpreted.

const INLINE = /(\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\s][^*]*)\*)/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const k = `${key}-${n++}`;
    if (match[2] !== undefined) {
      const href = match[3];
      out.push(
        href.startsWith("/client/") ? (
          <Link key={k} href={href} className="pai-inline-link">
            {match[2]}
          </Link>
        ) : (
          match[2]
        ),
      );
    } else if (match[4] !== undefined) out.push(<strong key={k}>{match[4]}</strong>);
    else if (match[5] !== undefined) out.push(<code key={k}>{match[5]}</code>);
    else if (match[6] !== undefined) out.push(<em key={k}>{match[6]}</em>);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function ChatMarkdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushParagraph = () => {
    if (paragraph.length) {
      const k = `p${blocks.length}`;
      blocks.push(
        <p key={k}>
          {paragraph.flatMap((line, i) => (i ? [<br key={`${k}-br${i}`} />, ...inline(line, `${k}-${i}`)] : inline(line, `${k}-${i}`)))}
        </p>,
      );
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      const k = `l${blocks.length}`;
      const items = list.items.map((item, i) => <li key={`${k}-${i}`}>{inline(item, `${k}-${i}`)}</li>);
      blocks.push(list.ordered ? <ol key={k}>{items}</ol> : <ul key={k}>{items}</ul>);
      list = null;
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]);
    } else if (!line.trim()) {
      flushParagraph();
      flushList();
    } else {
      flushList();
      // Treat "# Heading" as a bold line rather than a large heading.
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      paragraph.push(heading ? `**${heading[1]}**` : line);
    }
  }
  flushParagraph();
  flushList();
  return <div className="pai-md">{blocks}</div>;
}
