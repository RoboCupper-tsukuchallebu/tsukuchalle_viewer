import { describe, expect, test, vi } from "vitest";
import { GuideSource, guideFileName } from "../src/guide/guideSource.ts";
import { findParameterHelp } from "../src/guide/parameterHelp.ts";
import { sampleGuideMarkdown } from "./support/guideFixture.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const okResponse = (): Response => jsonResponse({ name: guideFileName, size_bytes: sampleGuideMarkdown.length, text: sampleGuideMarkdown });

describe("GuideSource", () => {
  test("service-manager の guide の API を、印の付いた GET で読み、ブロックとパラメータ表にして返す", async () => {
    // Arrange
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(okResponse()));
    const source = new GuideSource(fetcher);

    // Act
    const outcome = await source.load();

    // Assert
    expect(fetcher).toHaveBeenCalledWith(`/api/services/guide/${guideFileName}`, { headers: { "X-Requested-With": "tsukuchalle-viewer" }, cache: "no-store" });
    expect(outcome.kind).toBe("ok");
    if (outcome.kind === "ok") {
      expect(outcome.document.blocks.length).toBeGreaterThan(0);
      expect(findParameterHelp(outcome.document.parameterHelp, "controller_node", "v_max")).toBeDefined();
    }
  });

  test("読めた文書は覚えておき、2 回目からは読み直さない。isFresh のときだけ読み直す", async () => {
    // Arrange
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(okResponse()));
    const source = new GuideSource(fetcher);

    // Act
    await source.load();
    await source.load();
    await source.load(true);

    // Assert
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test("読んでいる最中の呼び出しは、同じ読み出しを待つ", async () => {
    // Arrange
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(okResponse()));
    const source = new GuideSource(fetcher);

    // Act
    await Promise.all([source.load(), source.load(), source.load(true)]);

    // Assert
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("読めなかったときは覚えず、次の呼び出しでもう一度読む", async () => {
    // Arrange
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError("offline")).mockImplementation(() => Promise.resolve(okResponse()));
    const source = new GuideSource(fetcher);

    // Act
    const first = await source.load();
    const second = await source.load();

    // Assert
    expect(first.kind).toBe("error");
    expect(second.kind).toBe("ok");
  });

  test("404 は、文書が無いか service-manager が古いと伝える", async () => {
    // Arrange
    const source = new GuideSource(() => Promise.resolve(jsonResponse({ error: "x was not found" }, 404)));

    // Act
    const outcome = await source.load();

    // Assert
    expect(outcome).toMatchObject({ kind: "error", message: expect.stringContaining("説明の文書がありません") as unknown });
  });

  test("409 などは、状態の番号と service-manager の理由を出す", async () => {
    // Arrange
    const source = new GuideSource(() => Promise.resolve(jsonResponse({ error: "lightnav-guide.md is too large" }, 409)));

    // Act
    const outcome = await source.load();

    // Assert
    expect(outcome).toMatchObject({ kind: "error", message: expect.stringMatching(/409.*too large/) as unknown });
  });

  test("本文が JSON でない（nginx のエラーなど）ときも、状態の番号を出して投げない", async () => {
    // Arrange
    const source = new GuideSource(() => Promise.resolve(new Response("<html>502</html>", { status: 502 })));

    // Act
    const outcome = await source.load();

    // Assert
    expect(outcome).toMatchObject({ kind: "error", message: expect.stringContaining("502") as unknown });
  });

  test("返事に text が無ければ、形が違うと伝える", async () => {
    // Arrange
    const source = new GuideSource(() => Promise.resolve(jsonResponse({ name: guideFileName })));

    // Act
    const outcome = await source.load();

    // Assert
    expect(outcome).toMatchObject({ kind: "error", message: expect.stringContaining("形が違います") as unknown });
  });

  test("つながらないときは、service-manager につながらないと伝える", async () => {
    // Arrange
    const source = new GuideSource(() => Promise.reject(new TypeError("Failed to fetch")));

    // Act
    const outcome = await source.load();

    // Assert
    expect(outcome).toMatchObject({ kind: "error", message: expect.stringContaining("つながりません") as unknown });
  });
});
