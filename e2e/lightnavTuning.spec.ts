import { expect, test, type Page } from "@playwright/test";
import { WebSocket as NodeWebSocket } from "ws";
import { tuningItems } from "../src/control/lightnavTuning.ts";
import { FakeFoxgloveServer, type FakeParameterRule } from "../test/support/fakeFoxgloveServer.ts";
import { sampleGuideMarkdown } from "../test/support/guideFixture.ts";

// スマートフォンの幅（Issue #25）。
const phoneViewport = { width: 360, height: 740 };
const minimumTouchTargetHeight = 44;
const connectionTimeoutMs = 10_000;

test.use({ viewport: phoneViewport });

let server: FakeFoxgloveServer;

const nameOf = (shortName: string): string => {
  const found = tuningItems.find((item) => item.shortName === shortName);
  if (found === undefined) {
    throw new Error(`項目が無い: ${shortName}`);
  }
  return found.parameterName;
};

test.beforeEach(async () => {
  server = await FakeFoxgloveServer.start();
  const startup: Record<string, [number, FakeParameterRule["valueType"], FakeParameterRule["direction"]]> = {
    inflation_radius_m: [0.4, "double", "increase-only"],
    blind_radius_m: [0.6, "double", "increase-only"],
    memory_max_age_s: [30, "double", "increase-only"],
    memory_max_range_m: [0.1, "double", "read-only"],
    arc_length_m: [2, "double", "increase-only"],
    arc_candidate_count: [15, "integer", "both"],
    v_avoid: [0.25, "double", "both"],
    w_max: [0.4, "double", "both"],
    default_arrival_radius_m: [1, "double", "both"],
    final_arrival_radius_m: [0.5, "double", "both"],
  };
  const values: Record<string, number> = {};
  const rules: Record<string, FakeParameterRule> = {};
  for (const [shortName, [value, valueType, direction]] of Object.entries(startup)) {
    values[nameOf(shortName)] = value;
    rules[nameOf(shortName)] = { valueType, direction, startupValue: value };
  }
  server.parameterModel = { values, writableLimitNames: {}, isResponding: true, isRejectingEverything: false, rules, absentNames: [nameOf("memory_unobserved_max_age_s")] };
});

test.afterEach(async () => {
  await server.stop();
});

/** ページが開く書き込み用の接続（/ws-control）を、偽のサーバーにつなぎ替える。 */
async function routeWritingConnectionToFakeServer(page: Page): Promise<void> {
  await page.routeWebSocket(/\/ws-control$/, (pageSocket) => {
    const upstream = new NodeWebSocket(server.url, "foxglove.sdk.v1");
    upstream.on("message", (data, isBinary) => {
      if (isBinary) {
        pageSocket.send(data as Buffer);
      } else {
        pageSocket.send((data as Buffer).toString("utf8"));
      }
    });
    pageSocket.onMessage((message) => {
      if (upstream.readyState === NodeWebSocket.OPEN) {
        upstream.send(message);
      }
    });
    pageSocket.onClose(() => {
      upstream.close();
    });
    upstream.on("open", () => {
      server.sendJson({ op: "serverInfo", name: "fake", capabilities: ["parameters"], supportedEncodings: [], sessionId: "e2e" }, server.latestSocket);
    });
  });
}

async function openParametersTab(page: Page): Promise<void> {
  await routeWritingConnectionToFakeServer(page);
  await page.addInitScript(() => {
    localStorage.setItem("tsukuchalle-viewer.selectedTab", "parameters");
  });
  await page.goto("/");
  await expect(page.locator('[data-tuning="inflation_radius_m-current"]')).toContainText("0.40 m", { timeout: connectionTimeoutMs });
}

test("幅 360 px の「パラメータ」のタブで、横にはみ出さず、入力欄とボタンが収まり、停止・一時停止が見える", async ({ page }) => {
  // Arrange・Act
  await openParametersTab(page);

  // Assert
  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(0);
  for (const selector of ['[data-tuning="inflation_radius_m-input"]', '[data-tuning="w_max-input"]', ".tuning-button >> nth=0", ".tuning-button >> nth=1"]) {
    await page.locator(selector).scrollIntoViewIfNeeded();
    const box = await page.locator(selector).boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(phoneViewport.width);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(minimumTouchTargetHeight);
  }
  for (const control of ["stop", "pause"]) {
    await expect(page.locator(`[data-control="${control}"]`)).toBeInViewport({ ratio: 1 });
  }
});

test("書き込みのスイッチが無効のあいだは適用できず、有効にして確認の画面を経ると変わる", async ({ page }) => {
  // Arrange
  await openParametersTab(page);
  const input = page.locator('[data-tuning="inflation_radius_m-input"]');
  await input.fill("0.8");
  const applyButton = page.getByRole("button", { name: "調整を適用", exact: true });
  await expect(applyButton).toBeDisabled();
  await expect(page.locator('[data-tuning="reason"]')).toContainText("書き込みのスイッチが無効");

  // Act
  await page.locator('[data-control="write-switch"]').check();
  await applyButton.click();

  // Assert
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("障害物を膨らませる幅: 0.40 m → 0.80 m");
  await expect(dialog).toContainText("設定ファイルの値に戻ります");
  await dialog.getByRole("button", { name: "変える" }).click();
  await expect(page.locator('[data-tuning="result"]')).toContainText("変えました");
  await expect(page.locator('[data-tuning="inflation_radius_m-current"]')).toContainText("0.80 m");
  expect(server.jsonReceived("setParameters")).toHaveLength(1);
});

test("ノードが拒むと、受け付けませんでしたと今の値・制約が出て、入力は残る", async ({ page }) => {
  // Arrange
  await openParametersTab(page);
  await page.locator('[data-control="write-switch"]').check();
  await page.locator('[data-tuning="inflation_radius_m-input"]').fill("0.2");

  // Act
  await page.getByRole("button", { name: "調整を適用", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "変える" }).click();

  // Assert
  const result = page.locator('[data-tuning="result"]');
  await expect(result).toContainText("ロボットが受け付けませんでした（今の値: 0.40 m）");
  await expect(result).toContainText("起動時の値より小さい値は受け付けられません");
  await expect(page.locator('[data-tuning="inflation_radius_m-input"]')).toHaveValue("0.2");
});

/** service-manager の説明の文書の API（Issue #51）を、試験用の文書で返す。 */
async function routeGuideDocument(page: Page): Promise<void> {
  await page.route("**/api/services/guide/lightnav-guide.md", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "lightnav-guide.md", size_bytes: 1, text: sampleGuideMarkdown }) }),
  );
}

test("幅 360 px で、「？」を押すと意味・既定値・X13 の値・走行中に変更が出て、横にはみ出さず、もう一度押すと閉じる", async ({ page }) => {
  // Arrange
  await routeGuideDocument(page);
  await openParametersTab(page);
  const helpButton = page.locator('[data-tuning="inflation_radius_m-help-button"]');
  await helpButton.scrollIntoViewIfNeeded();
  expect((await helpButton.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(minimumTouchTargetHeight);

  // Act
  await helpButton.click();

  // Assert
  const help = page.locator('[data-tuning="inflation_radius_m-help"]');
  await expect(help).toContainText("障害物の周りに足す余白");
  await expect(help).toContainText("0.30");
  await expect(help).toContainText("0.50");
  await expect(help).toContainText("大きくする方向だけ");
  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(0);
  await helpButton.click();
  await expect(help).toBeHidden();
});

test("表に行が無い項目の「？」は「説明がありません」と出る", async ({ page }) => {
  // Arrange
  await routeGuideDocument(page);
  await openParametersTab(page);

  // Act
  await page.locator('[data-tuning="w_max-help-button"]').click();

  // Assert
  await expect(page.locator('[data-tuning="w_max-help"]')).toHaveText("説明がありません");
});

test("「説明」のタブで文書全体を読め、幅 360 px で横にはみ出さない", async ({ page }) => {
  // Arrange
  await routeGuideDocument(page);
  await page.addInitScript(() => {
    localStorage.setItem("tsukuchalle-viewer.selectedTab", "guide");
  });

  // Act
  await page.goto("/");

  // Assert
  const content = page.locator('[data-guide="content"]');
  await expect(content.getByRole("heading", { name: "lightnav の使い方" })).toBeVisible();
  await expect(content.locator("table").first()).toContainText("inflation_radius_m");
  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(0);
});
