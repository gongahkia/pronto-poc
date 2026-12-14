import type { ReactNode } from "react";

// Card descriptions on the team board: a small, safe Markdown subset.
// - Paragraphs, "-"/"*"/"1." lists, **bold**, *italic*, `code`.
// - Links: [label](https://…) and bare https:// URLs, opened in a new tab.
// - A link on a line of its own becomes media when it points at one:
//   images/GIFs (.png .jpg .jpeg .gif .webp .avif, or ![alt](url)), videos
//   (.mp4 .webm .mov) and YouTube or Loom players.
// Only http(s) URLs are used; no HTML is interpreted.

const IMAGE = /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i;
const VIDEO = /\.(mp4|webm|mov)(\?.*)?$/i;

function safeUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function youtubeId(url: URL): string | null {
  const host = url.hostname.replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.slice(1);
  else if (host === "youtube.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else id = /^\/(shorts|embed|live)\/([^/]+)/.exec(url.pathname)?.[2] ?? null;
  }
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
}
function loomId(url: URL): string | null {
  if (url.hostname.replace(/^www\./, "") !== "loom.com") return null;
  return /^\/(share|embed)\/([0-9a-f]{32})/.exec(url.pathname)?.[2] ?? null;
}

export type MediaKind = "image" | "video" | "youtube" | "loom";
export function mediaKind(raw: string): MediaKind | null {
  const url = safeUrl(raw);
  if (!url) return null;
  if (youtubeId(url)) return "youtube";
  if (loomId(url)) return "loom";
  if (IMAGE.test(url.pathname)) return "image";
  if (VIDEO.test(url.pathname)) return "video";
  return null;
}

/** What a description contains, for the small hints on a board card. */
export function descriptionHints(text: string) {
  const urls = [...text.matchAll(/https?:\/\/[^\s)<>]+/g)].map((m) => m[0]);
  const media = urls.filter((u) => mediaKind(u));
  return { links: urls.length - media.length, media: media.length };
}

function Media({ src, alt }: { src: string; alt: string }) {
  const url = safeUrl(src)!;
  const kind = mediaKind(src);
  const frame = "aspect-video w-full rounded-lg border border-line";
  if (kind === "youtube")
    return (
      <iframe
        className={frame}
        src={`https://www.youtube-nocookie.com/embed/${youtubeId(url)}`}
        title={alt || "YouTube video"}
        loading="lazy"
        allow="encrypted-media; picture-in-picture; fullscreen"
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
      />
    );
  if (kind === "loom")
    return (
      <iframe
        className={frame}
        src={`https://www.loom.com/embed/${loomId(url)}`}
        title={alt || "Loom video"}
        loading="lazy"
        allow="fullscreen"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
      />
    );
  if (kind === "video")
    return <video className="w-full rounded-lg border border-line" src={url.toString()} controls preload="metadata" />;
  return (
    <a href={url.toString()} target="_blank" rel="noopener noreferrer" className="block">
      {/* eslint-disable-next-line @next/next/no-img-element -- arbitrary external images from card links */}
      <img src={url.toString()} alt={alt} loading="lazy" referrerPolicy="no-referrer" className="max-h-96 rounded-lg border border-line" />
    </a>
  );
}

const INLINE = /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"])|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\s][^*]*)\*)/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const k = `${key}-${n++}`;
    const href = match[3] ?? match[4];
    if (href && safeUrl(href)) {
      out.push(
        <a key={k} href={href} target="_blank" rel="noopener noreferrer" className="break-words text-accent underline underline-offset-2">
          {match[2] ?? href}
        </a>,
      );
    } else if (match[5] !== undefined) out.push(<strong key={k}>{match[5]}</strong>);
    else if (match[6] !== undefined) out.push(<code key={k} className="rounded bg-surface px-1 text-[0.9em]">{match[6]}</code>);
    else if (match[7] !== undefined) out.push(<em key={k}>{match[7]}</em>);
    else out.push(match[0]);
    last = at + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A line that is only a media link (or ![alt](url)) renders as that media. */
function mediaLine(line: string): { src: string; alt: string } | null {
  const trimmed = line.trim();
  const image = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.exec(trimmed);
  if (image && safeUrl(image[2])) return { src: image[2], alt: image[1] };
  const linked = /^\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/.exec(trimmed);
  const bare = /^https?:\/\/\S+$/.test(trimmed) ? trimmed : null;
  const src = linked?.[2] ?? bare;
  return src && mediaKind(src) ? { src, alt: linked?.[1] ?? "" } : null;
}

export function BoardMarkdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const k = `p${blocks.length}`;
    blocks.push(
      <p key={k}>
        {paragraph.flatMap((line, i) => (i ? [<br key={`${k}-br${i}`} />, ...inline(line, `${k}-${i}`)] : inline(line, `${k}-${i}`)))}
      </p>,
    );
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const k = `l${blocks.length}`;
    const items = list.items.map((item, i) => <li key={`${k}-${i}`}>{inline(item, `${k}-${i}`)}</li>);
    blocks.push(list.ordered ? <ol key={k} className="list-decimal pl-5">{items}</ol> : <ul key={k} className="list-disc pl-5">{items}</ul>);
    list = null;
  };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const media = mediaLine(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (media) {
      flushParagraph();
      flushList();
      blocks.push(<Media key={`m${blocks.length}`} src={media.src} alt={media.alt} />);
    } else if (bullet || numbered) {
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
      paragraph.push(line);
    }
  }
  flushParagraph();
  flushList();
  return <div className="space-y-2 text-sm leading-relaxed">{blocks}</div>;
}
