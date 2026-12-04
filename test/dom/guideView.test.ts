// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GuideSource } from "../../src/guide/guideSource.ts";
import { parseMarkdown } from "../../src/guide/markdown.ts";
import { renderMarkdownBlocks } from "../../src/guide/markdownDom.ts";
import { mountGuidePanel } from "../../src/panels/guide/index.ts";
import { sampleGuideMarkdown } from "../support/guideFixture.ts";

let container: HTMLElement;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  document.body.replaceChildren();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("renderMarkdownBlocks", () => {
  test("見出し・段落・箇条書き・表・コード・太字を、対応する要素にする（文書の # は h3 から）", () => {
    // Arrange・Act
    container.append(...renderMarkdownBlocks(parseMarkdown(sampleGuideMarkdown)));

    // Assert
    expect(container.querySelector("h3")?.textContent).toBe("lightnav の使い方");
    expect(container.querySelector("h4")?.textContent).toBe("走行の調整");
    expect(container.querySelectorAll("h5")).toHaveLength(2);
    expect(container.querySelector("p strong")?.textContent).toBe("走る前に");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
    expect(container.querySelectorAll("table")).toHaveLength(2);
    expect(container.querySelectorAll("th")).toHaveLength(10);
    expect(container.querySelector("tbody td code")?.textContent).toBe("inflation_radius_m");
    expect(container.querySelector("pre code")?.textContent).toBe("ros2 param get /controller_node v_max");
  });

  test("文書に書いた HTML は要素にならず、書いたままの文字で出る（innerHTML を使わない）", () => {
    // Arrange
    const hostile = "<img src=x onerror=alert(1)>\n\n[押す](javascript:alert(1))\n\n| <b>a</b> |\n|---|\n| <script>alert(1)</script> |\n\n```\n<script>alert(2)</script>\n```";

    // Act
    container.append(...renderMarkdownBlocks(parseMarkdown(hostile)));

    // Assert
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(container.textContent).toContain("<script>alert(2)</script>");
    expect(container.textContent).toContain("押す");
    expect(container.textContent).not.toContain("javascript:");
  });
});

describe("「説明」のタブ", () => {
  test("開くと文書を読んで出し、読んでいる間は読み込み中と出る", async () => {
    // Arrange
    let respond: (response: Response) => void = () => undefined;
    const source = new GuideSource(() => new Promise<Response>((resolve) => { respond = resolve; }));

    // Act
    const dispose = mountGuidePanel(container, source);

    // Assert
    expect(container.querySelector('[data-guide="message"]')?.textContent).toContain("読んでいます");
    respond(jsonResponse({ name: "lightnav-guide.md", size_bytes: 1, text: sampleGuideMarkdown }));
    await settle();
    expect(container.querySelector('[data-guide="message"]')?.textContent).toBe("");
    expect(container.querySelector('[data-guide="content"] table')).not.toBeNull();
    dispose();
    expect(container.children).toHaveLength(0);
  });

  test("読めなければ理由を出し、「読み直す」で読み直せる", async () => {
    // Arrange
    let isFirst = true;
    const source = new GuideSource(() => {
      const wasFirst = isFirst;
      isFirst = false;
      return Promise.resolve(wasFirst ? jsonResponse({ error: "x" }, 404) : jsonResponse({ name: "lightnav-guide.md", size_bytes: 1, text: "# 読めた" }));
    });
    const dispose = mountGuidePanel(container, source);
    await settle();
    const message = container.querySelector('[data-guide="message"]');
    expect(message?.textContent).toContain("説明の文書がありません");
    expect(message?.classList.contains("is-error")).toBe(true);

    // Act
    container.querySelector<HTMLButtonElement>(".guide-reload-button")?.click();
    await settle();

    // Assert
    expect(message?.textContent).toBe("");
    expect(container.querySelector('[data-guide="content"] h3')?.textContent).toBe("読めた");
    dispose();
  });

  test("閉じたあとに読み込みが終わっても、画面には何も出さない", async () => {
    // Arrange
    let respond: (response: Response) => void = () => undefined;
    const source = new GuideSource(() => new Promise<Response>((resolve) => { respond = resolve; }));
    const dispose = mountGuidePanel(container, source);

    // Act
    dispose();
    respond(jsonResponse({ name: "lightnav-guide.md", size_bytes: 1, text: "# 遅い" }));
    await settle();

    // Assert
    expect(container.textContent).toBe("");
  });
});
