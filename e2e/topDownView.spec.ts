import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeFoxgloveServer, sampleChannel } from "../test/support/fakeFoxgloveServer.ts";

const viewports = [{ name: "幅 360 px", size: { width: 360, height: 740 } }, { name: "デスクトップ", size: { width: 1280, height: 900 } }] as const;
const identity = { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
const staticTransformChannelId = 61;
/** 画面の中心から離してクリックする量（ピクセル）。 */
const clickOffsetPixels = 60;
let server: FakeFoxgloveServer;

test.beforeEach(async () => {
  server = await FakeFoxgloveServer.start();
});
test.afterEach(async () => {
  await server.stop();
});

/** map → base_link の TF（JSON）を送り、3D パネルを開いて、地面への投影ができる状態にする。 */
async function openThreeDimensionalPanel(page: Page): Promise<Locator> {
  await page.addInitScript(() => { localStorage.setItem("tsukuchalle-viewer.selectedTab", "3d"); });
  await page.goto(`/?ws=${encodeURIComponent(server.url)}`);
  await expect.poll(() => server.sockets.length).toBeGreaterThan(0);
  server.sendJson({ op: "advertise", channels: [{ ...sampleChannel, id: staticTransformChannelId, topic: "/tf_static", schemaName: "tf2_msgs/msg/TFMessage" }] });
  const findSubscription = () => server.jsonReceived("subscribe").flatMap((message) => message["subscriptions"] as { id: number; channelId: number }[]).find((candidate) => candidate.channelId === staticTransformChannelId);
  await expect.poll(findSubscription).toBeDefined();
  const header = Buffer.alloc(13);
  header.writeUInt8(1, 0);
  header.writeUInt32LE(findSubscription()?.id ?? 0, 1);
  const payload = Buffer.from(JSON.stringify({ transforms: [{ header: { frame_id: "map" }, child_frame_id: "base_link", transform: identity }] }));
  server.sendBinary(Buffer.concat([header, payload]));
  const canvas = page.locator(".view-3d-canvas canvas");
  await expect(canvas).toBeVisible();
  await expect(page.locator(".panel-3d [role=status]").first()).not.toContainText("3D を描けません");
  return canvas;
}

/**
 * canvas の見えている部分の中心。幅 360 px では上部バー（sticky）が canvas の上を覆うことがあるので、その下から測る。
 * 上から見る表示の中心は、透視の注視点（既定は原点）。見えている部分の中心とずれる分は、比べる側で差を取る。
 */
async function visibleCenterOf(page: Page, canvas: Locator): Promise<{ x: number; y: number }> {
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("canvas の位置が取れません");
  const topBarBottom = await page.evaluate(() => document.querySelector(".top-bar")?.getBoundingClientRect().bottom ?? 0);
  const viewportHeight = page.viewportSize()?.height ?? 0;
  const visibleTop = Math.max(box.y, topBarBottom);
  const visibleBottom = Math.min(box.y + box.height, viewportHeight);
  return { x: box.x + box.width / 2, y: (visibleTop + visibleBottom) / 2 };
}

async function lastWaypoint(page: Page): Promise<{ x: number; y: number }> {
  const row = page.locator(".panel-waypoints li").last();
  return {
    x: Number(await row.locator('input[data-coordinate="x"]').inputValue()),
    y: Number(await row.locator('input[data-coordinate="y"]').inputValue()),
  };
}

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    test.use({ viewport: viewport.size });

    test("上から見る表示では、画面の右が +x、上が +y で waypoint を置ける", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const toggle = page.locator('[data-control="top-down-view"]');
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      const center = await visibleCenterOf(page, canvas);

      await page.mouse.click(center.x, center.y);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(1);
      const origin = await lastWaypoint(page);
      await page.mouse.click(center.x + clickOffsetPixels, center.y);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(2);
      const right = await lastWaypoint(page);
      await page.mouse.click(center.x, center.y - clickOffsetPixels);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(3);
      const up = await lastWaypoint(page);

      expect(right.x - origin.x).toBeGreaterThan(0.5);
      expect(Math.abs(right.y - origin.y)).toBeLessThan(0.1);
      expect(up.y - origin.y).toBeGreaterThan(0.5);
      expect(Math.abs(up.x - origin.x)).toBeLessThan(0.1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test("地図で初期位置を決めると上から見る表示になり、クリックで位置、ドラッグで向きが入り、照合の当たりの欄が出る", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const toggle = page.locator('[data-control="top-down-view"]');
      await expect(toggle).toHaveAttribute("aria-pressed", "false");

      await page.locator('[data-control="initial-pose-mode"]').click();
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      const center = await visibleCenterOf(page, canvas);
      await page.mouse.move(center.x, center.y);
      await page.mouse.down();
      await page.mouse.move(center.x, center.y - clickOffsetPixels, { steps: 4 });
      await page.mouse.up();

      await expect(page.locator('[data-control="initial-pose-yaw"]')).toHaveValue("90.0");
      expect(Number.isFinite(Number(await page.locator('[data-control="initial-pose-x"]').inputValue()))).toBe(true);
      await expect(page.locator('[data-control="initial-pose-x"]')).not.toHaveValue("");
      await expect(page.locator('[data-control="initial-pose-evaluation"]')).toContainText("照合の当たり");
      await page.locator('[data-control="initial-pose-mode"]').click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
}
