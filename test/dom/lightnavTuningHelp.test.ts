// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { tuningItems } from "../../src/control/lightnavTuning.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { GuideSource } from "../../src/guide/guideSource.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountLightnavTuningSection } from "../../src/panels/parameters/lightnavTuningSection.ts";
import { sampleGuideMarkdown } from "../support/guideFixture.ts";

let container: HTMLElement;
let disposeSection: (() => void) | undefined;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const guideResponse = (): Response => jsonResponse({ name: "lightnav-guide.md", size_bytes: 1, text: sampleGuideMarkdown });

async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** 書き込み用の接続が無い画面（閲覧先を変えているとき）。説明の「？」は、接続が無くても使える。 */
function mount(source: GuideSource): void {
  const context = { connections: { writing: null }, writeGate: new WriteGate() } as unknown as PanelContext;
  disposeSection = mountLightnavTuningSection(container, context, source);
}

const helpButton = (shortName: string): HTMLButtonElement => {
  const found = container.querySelector<HTMLButtonElement>(`[data-tuning="${shortName}-help-button"]`);
  if (found === null) {
    throw new Error(`「？」が無い: ${shortName}`);
  }
  return found;
};
const helpBox = (shortName: string): HTMLElement => {
  const found = container.querySelector<HTMLElement>(`[data-tuning="${shortName}-help"]`);
  if (found === null) {
    throw new Error(`説明の箱が無い: ${shortName}`);
  }
  return found;
};

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  disposeSection?.();
  disposeSection = undefined;
  document.body.replaceChildren();
});

describe("パラメータの「？」", () => {
  test("どの項目にも「？」が 1 つあり、説明は閉じていて、項目の名前を読み上げる", () => {
    // Arrange・Act
    mount(new GuideSource(() => Promise.resolve(guideResponse())));

    // Assert
    expect(container.querySelectorAll(".tuning-help-button")).toHaveLength(tuningItems.length);
    for (const item of tuningItems) {
      expect(helpButton(item.shortName).getAttribute("aria-label")).toBe(`${item.label}の説明`);
      expect(helpButton(item.shortName).getAttribute("aria-expanded")).toBe("false");
      expect(helpBox(item.shortName).hidden).toBe(true);
    }
  });

  test("押すと、文書のパラメータ表から、意味・既定値・X13 の値・走行中に変更を出す", async () => {
    // Arrange
    mount(new GuideSource(() => Promise.resolve(guideResponse())));

    // Act
    helpButton("inflation_radius_m").click();
    await settle();

    // Assert
    const box = helpBox("inflation_radius_m");
    expect(box.hidden).toBe(false);
    expect(helpButton("inflation_radius_m").getAttribute("aria-expanded")).toBe("true");
    expect([...box.querySelectorAll("dt")].map((term) => term.textContent)).toEqual(["意味", "既定値", "X13 の値", "走行中に変更"]);
    expect([...box.querySelectorAll("dd")].map((value) => value.textContent)).toEqual([
      "障害物の周りに足す余白（m）。大きいほど離れて避ける", "0.30", "0.50", "大きくする方向だけ",
    ]);
    expect(box.querySelector("dd strong")?.textContent).toBe("大きい");
  });

  test("ノードを取り違えない（controller_node の v_max は、controller_node の表の行を出す）", async () => {
    // Arrange
    mount(new GuideSource(() => Promise.resolve(guideResponse())));

    // Act
    helpButton("v_max").click();
    await settle();

    // Assert
    expect(helpBox("v_max").textContent).toContain("経路をたどる最大の速さ");
  });

  test("表に行が無い項目は「説明がありません」と出す", async () => {
    // Arrange
    mount(new GuideSource(() => Promise.resolve(guideResponse())));

    // Act
    helpButton("w_max").click();
    await settle();

    // Assert
    expect(helpBox("w_max").textContent).toBe("説明がありません");
  });

  test("もう一度押すと閉じる。開き直すと、読み直さずに出す", async () => {
    // Arrange
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(guideResponse()));
    mount(new GuideSource(fetcher));
    helpButton("v_max").click();
    await settle();

    // Act
    helpButton("v_max").click();

    // Assert
    expect(helpBox("v_max").hidden).toBe(true);
    expect(helpButton("v_max").getAttribute("aria-expanded")).toBe("false");
    helpButton("v_max").click();
    await settle();
    expect(helpBox("v_max").textContent).toContain("経路をたどる最大の速さ");
    helpButton("blind_radius_m").click();
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("文書を読めなければ、その理由を出し、次に押したときにもう一度読む", async () => {
    // Arrange
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ error: "x" }, 404)).mockImplementation(() => Promise.resolve(guideResponse()));
    mount(new GuideSource(fetcher));

    // Act
    helpButton("v_max").click();
    await settle();

    // Assert
    expect(helpBox("v_max").textContent).toContain("説明の文書がありません");
    helpButton("v_max").click();
    helpButton("v_max").click();
    await settle();
    expect(helpBox("v_max").textContent).toContain("経路をたどる最大の速さ");
  });

  test("読んでいる間に閉じたら、あとから届いた結果で開き直さない", async () => {
    // Arrange
    let respond: (response: Response) => void = () => undefined;
    mount(new GuideSource(() => new Promise<Response>((resolve) => { respond = resolve; })));
    helpButton("v_max").click();
    expect(helpBox("v_max").textContent).toContain("読んでいます");

    // Act
    helpButton("v_max").click();
    respond(guideResponse());
    await settle();

    // Assert
    expect(helpBox("v_max").hidden).toBe(true);
    expect(helpBox("v_max").textContent).toBe("");
  });

  test("「？」は入力欄の下の項目の値や適用のボタンを変えない（押しても入力は触らない）", async () => {
    // Arrange
    mount(new GuideSource(() => Promise.resolve(guideResponse())));
    const applyButton = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === "調整を適用");

    // Act
    helpButton("inflation_radius_m").click();
    await settle();

    // Assert
    expect(applyButton?.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>('[data-tuning="inflation_radius_m-input"]')?.value).toBe("");
  });
});
