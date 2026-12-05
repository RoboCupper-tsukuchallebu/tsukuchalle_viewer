import { expect, test, type Page } from "@playwright/test";
import { FakeFoxgloveServer } from "../test/support/fakeFoxgloveServer.ts";

// 地図ファイルの全表示と走行軌跡（Issue #53）。本物のブラウザ（WebGL）で、map.pcd を読んで描く。
// CI の描画は CPU（ソフトウェア）なので、描いて確かめるのは 100 万点まで。上限を超える間引きは、点の数の表示だけ確かめる（300 万点の描画は手元で確認済み）。
const viewport = { width: 1280, height: 900 };
const gridSideMeters = 40;
const renderedPointCount = 1_000_000;
const drawTimeoutMilliseconds = 40_000;
let server: FakeFoxgloveServer;

test.beforeEach(async () => {
  server = await FakeFoxgloveServer.start();
});
test.afterEach(async () => {
  await server.stop();
});

/** lightnav の map.pcd と同じ形（FIELDS x y z、SIZE 4 4 4、TYPE F F F、DATA binary）。点は格子の上に、高さをなだらかに変えて置く。 */
function binaryPcd(pointCount: number): Buffer {
  const header = Buffer.from(`# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${String(pointCount)}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${String(pointCount)}\nDATA binary\n`);
  const body = Buffer.alloc(pointCount * 12);
  const side = Math.ceil(Math.sqrt(pointCount));
  for (let index = 0; index < pointCount; index++) {
    const x = ((index % side) / side) * gridSideMeters - gridSideMeters / 2;
    const y = (Math.floor(index / side) / side) * gridSideMeters - gridSideMeters / 2;
    body.writeFloatLE(x, index * 12);
    body.writeFloatLE(y, index * 12 + 4);
    body.writeFloatLE(Math.sin(x / 5) + Math.cos(y / 5), index * 12 + 8);
  }
  return Buffer.concat([header, body]);
}

const trajectoryCsv = ["stamp_sec,x,y,z,roll,pitch,yaw,position_std_m", ...Array.from({ length: 50 }, (_, index) => `${String(index)},${String(index - 25)},${String(Math.sin(index / 5) * 8)},0,0,0,0,0.1`)].join("\n");

async function mockMapFiles(page: Page, pointCount: number): Promise<void> {
  const pcd = binaryPcd(pointCount);
  await page.route("**/api/services/active_map/map.pcd", (route) => route.fulfill({ status: 200, contentType: "application/octet-stream", body: pcd }));
  await page.route("**/api/services/active_map/trajectory.csv", (route) => route.fulfill({ status: 200, contentType: "text/csv", body: trajectoryCsv }));
  await page.route("**/api/services/maps", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ maps: [{ name: "course", modified_at: "2026-12-03T07:00:00Z", is_replaced: false, has_map_pcd: true, has_map_yaml: true }] }) }));
}

/** TF を 1 つも送らずに 3D パネルを開く（localization が動いていない状態）。 */
async function openThreeDimensionalPanelWithoutTransforms(page: Page): Promise<void> {
  await page.addInitScript(() => { localStorage.setItem("tsukuchalle-viewer.selectedTab", "3d"); });
  await page.goto(`/?ws=${encodeURIComponent(server.url)}`);
  await expect(page.locator(".view-3d-canvas canvas")).toBeVisible();
  await expect(page.locator(".panel-3d > [role=status]")).not.toContainText("3D を描けません");
}

test.use({ viewport });

test("既定ではオフで、何も読み込まない。押すと TF が無くても map frame で 100 万点を描く", async ({ page }) => {
  test.setTimeout(120_000);
  const requests: string[] = [];
  page.on("request", (request) => { requests.push(new URL(request.url()).pathname); });
  await mockMapFiles(page, renderedPointCount);
  await openThreeDimensionalPanelWithoutTransforms(page);
  const mapSwitch = page.locator('input[data-control="full-map"]');
  await expect(mapSwitch).not.toBeChecked();
  await expect(page.locator('input[data-control="full-trajectory"]')).not.toBeChecked();
  expect(requests.filter((path) => path.includes("active_map"))).toEqual([]);
  const canvas = page.locator(".view-3d-canvas canvas");
  const before = await canvas.screenshot();

  await mapSwitch.check();

  await expect(page.locator('[data-control="full-map-status"]')).toHaveText("地図ファイル: 1,000,000 点を表示しています", { timeout: drawTimeoutMilliseconds });
  await expect(page.locator(".view-3d-controls select").first()).toHaveValue("map");
  await expect(page.locator(".panel-3d > [role=status]")).not.toContainText("TF がありません");
  await expect.poll(async () => (await canvas.screenshot()).equals(before), { timeout: drawTimeoutMilliseconds }).toBe(false);

  await mapSwitch.uncheck();
  await expect(page.locator('[data-control="full-map-status"]')).toBeHidden();
  await expect.poll(async () => (await canvas.screenshot()).equals(before), { timeout: drawTimeoutMilliseconds }).toBe(true);
});

test("上限（3,500,000 点）を超える map.pcd は間引いて描き、間引いたと画面に出す", async ({ page }) => {
  await mockMapFiles(page, 3_600_000);
  await openThreeDimensionalPanelWithoutTransforms(page);

  await page.locator('input[data-control="full-map"]').check();

  await expect(page.locator('[data-control="full-map-status"]')).toHaveText(
    "地図ファイル: 全 3,600,000 点を、上限 3,500,000 点に等間隔に間引いて表示しています（画面での間引き）",
    { timeout: drawTimeoutMilliseconds },
  );
});

test("走行軌跡は地図とは別のスイッチで線を重ね、切ると消える。保存した地図の一覧も出る", async ({ page }) => {
  await mockMapFiles(page, 1000);
  await openThreeDimensionalPanelWithoutTransforms(page);
  const canvas = page.locator(".view-3d-canvas canvas");
  const before = await canvas.screenshot();

  await page.locator('input[data-control="full-trajectory"]').check();

  await expect(page.locator('[data-control="full-map-status"]')).toHaveText("走行軌跡: 50 点を表示しています");
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
  await expect(page.locator('select[data-control="full-map-source"] option')).toHaveCount(2);

  await page.locator('input[data-control="full-trajectory"]').uncheck();
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(true);
});

test("map.pcd が無いときは理由を出してスイッチを戻す", async ({ page }) => {
  await page.route("**/api/services/active_map/map.pcd", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "map.pcd was not found" }) }));
  await page.route("**/api/services/maps", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "the saved maps directory (data/maps) was not found" }) }));
  await openThreeDimensionalPanelWithoutTransforms(page);

  await page.locator('input[data-control="full-map"]').check();

  await expect(page.locator('[data-control="full-map-status"]')).toContainText("map.pcd（現在の地図（data/map））がありません");
  await expect(page.locator('input[data-control="full-map"]')).not.toBeChecked();
});
