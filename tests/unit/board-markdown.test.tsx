// @vitest-environment node
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BoardMarkdown, descriptionHints, mediaKind } from "../../board/components/board-markdown";

describe("board card descriptions", () => {
  it("recognises images, GIFs, videos and YouTube/Loom links", () => {
    expect(mediaKind("https://i.imgur.com/abc.gif")).toBe("image");
    expect(mediaKind("https://example.com/shot.PNG?x=1")).toBe("image");
    expect(mediaKind("https://cdn.example.com/demo.mp4")).toBe("video");
    expect(mediaKind("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("youtube");
    expect(mediaKind("https://youtu.be/dQw4w9WgXcQ")).toBe("youtube");
    expect(mediaKind("https://www.loom.com/share/0123456789abcdef0123456789abcdef")).toBe("loom");
    expect(mediaKind("https://example.com/page")).toBeNull();
    expect(mediaKind("javascript:alert(1)")).toBeNull();
  });

  it("renders links, formatting and media, and never raw HTML", () => {
    const html = renderToStaticMarkup(
      <BoardMarkdown
        text={[
          "See **the spec** at https://example.com/spec and [the doc](https://docs.example.com).",
          "- one",
          "- two",
          "https://i.imgur.com/abc.gif",
          "https://youtu.be/dQw4w9WgXcQ",
          "https://cdn.example.com/demo.mp4",
          "<script>alert(1)</script> [bad](javascript:alert(1))",
        ].join("\n")}
      />,
    );
    expect(html).toContain('<strong>the spec</strong>');
    expect(html).toContain('href="https://example.com/spec" target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('>the doc</a>');
    expect(html).toContain("<li>one</li>");
    expect(html).toContain('<img src="https://i.imgur.com/abc.gif"');
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(html).toContain('<video class="w-full rounded-lg border border-line" src="https://cdn.example.com/demo.mp4" controls=""');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript');
  });

  it("counts links and media for the card hints", () => {
    expect(descriptionHints("a https://x.com b https://i.imgur.com/a.png https://youtu.be/dQw4w9WgXcQ")).toEqual({ links: 1, media: 2 });
  });
});
