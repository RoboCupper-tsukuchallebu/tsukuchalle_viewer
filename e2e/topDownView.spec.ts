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

type MapPoint = { x: number; y: number };
type PixelPoint = { x: number; y: number };
/** 右ドラッグ・Shift+右ドラッグ・ホイールで視点を動かす量（ピクセル）。 */
const cameraDragPixels = 120;
const wheelNotchDelta = -300;
/** 視点が変わったと見なす最小の地図上の変化（m）。 */
const minimumViewChangeMeters = 0.3;
/** 同じ視点なら同じ地図上の点になるはずの許容（m）。 */
const sameViewToleranceMeters = 0.01;

/** 初期位置の欄から、いま候補になっている地図上の位置を読む。 */
async function pickedInitialPose(page: Page): Promise<MapPoint> {
  return {
    x: Number(await page.locator('[data-control="initial-pose-x"]').inputValue()),
    y: Number(await page.locator('[data-control="initial-pose-y"]').inputValue()),
  };
}

/** 左クリックで初期位置を置き、置かれた位置を返す（視点が同じなら、同じ画面の点は同じ位置になる）。 */
async function placeInitialPoseAt(page: Page, point: PixelPoint): Promise<MapPoint> {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.up();
  return pickedInitialPose(page);
}

async function dragWith(page: Page, button: "left" | "right", from: PixelPoint, delta: PixelPoint): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move(from.x + delta.x, from.y + delta.y, { steps: 6 });
  await page.mouse.up({ button });
}

function distanceBetween(first: MapPoint, second: MapPoint): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

/** 右クリックのコンテキストメニューが出る（既定の動作が止められていない）contextmenu の数を数える。 */
async function countContextMenusNotPrevented(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { contextMenusNotPrevented?: number }).contextMenusNotPrevented ?? 0);
}

async function watchContextMenus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = window as unknown as { contextMenusNotPrevented?: number };
    target.contextMenusNotPrevented = 0;
    window.addEventListener("contextmenu", (event) => {
      if (!event.defaultPrevented) target.contextMenusNotPrevented = (target.contextMenusNotPrevented ?? 0) + 1;
    });
  });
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

    test("初期位置のモードでも、ホイールで拡大縮小・右ドラッグで平行移動ができ、左で置ける（上から見る表示）", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      await page.locator('[data-control="initial-pose-mode"]').click();
      await expect(page.locator('[data-control="top-down-view"]')).toHaveAttribute("aria-pressed", "true");
      const center = await visibleCenterOf(page, canvas);
      const probe = { x: center.x + clickOffsetPixels, y: center.y };
      await watchContextMenus(page);

      const centerBefore = await placeInitialPoseAt(page, center);
      const probeBefore = await placeInitialPoseAt(page, probe);
      expect(distanceBetween(centerBefore, probeBefore)).toBeGreaterThan(minimumViewChangeMeters);

      // ホイールで拡大すると、同じ画面の距離が地図の上では短くなる。置いた位置は変わらない。
      await page.mouse.move(center.x, center.y);
      await page.mouse.wheel(0, wheelNotchDelta);
      await page.mouse.wheel(0, wheelNotchDelta);
      await expect.poll(async () => distanceBetween(await placeInitialPoseAt(page, center), await placeInitialPoseAt(page, probe))).toBeLessThan(distanceBetween(centerBefore, probeBefore) * 0.8);

      // 右ドラッグは平行移動。候補は動かさず、移動後に左で置くと別の場所になる。
      const candidateBeforePan = await placeInitialPoseAt(page, center);
      await dragWith(page, "right", center, { x: -cameraDragPixels, y: 0 });
      expect(await pickedInitialPose(page)).toEqual(candidateBeforePan);
      const centerAfterPan = await placeInitialPoseAt(page, center);
      expect(centerAfterPan.x - candidateBeforePan.x).toBeGreaterThan(minimumViewChangeMeters);
      expect(Math.abs(centerAfterPan.y - candidateBeforePan.y)).toBeLessThan(sameViewToleranceMeters);

      // 左ドラッグは向きを決める。視点は動かさない。
      await dragWith(page, "left", center, { x: 0, y: -clickOffsetPixels });
      await expect(page.locator('[data-control="initial-pose-yaw"]')).toHaveValue("90.0");
      expect(distanceBetween(await placeInitialPoseAt(page, center), centerAfterPan)).toBeLessThan(sameViewToleranceMeters);
      expect(await countContextMenusNotPrevented(page)).toBe(0);
    });

    test("初期位置のモードで 3D に戻しても、右ドラッグで回転・Shift+右ドラッグで平行移動・ホイールで拡大縮小ができ、左で置ける", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      await page.locator('[data-control="initial-pose-mode"]').click();
      const toggle = page.locator('[data-control="top-down-view"]');
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      const center = await visibleCenterOf(page, canvas);
      const probe = { x: center.x + clickOffsetPixels, y: center.y + clickOffsetPixels };
      await watchContextMenus(page);
      const probeBefore = await placeInitialPoseAt(page, probe);

      // 左ドラッグは向きを決めるだけで、視点は動かさない。
      await dragWith(page, "left", center, { x: clickOffsetPixels, y: 0 });
      expect(distanceBetween(await placeInitialPoseAt(page, probe), probeBefore)).toBeLessThan(sameViewToleranceMeters);

      // 右ドラッグは回転（注視点まわり）。画面の同じ点が、別の場所を指すようになる。
      const candidateBeforeRotate = await placeInitialPoseAt(page, probe);
      await dragWith(page, "right", center, { x: cameraDragPixels, y: 0 });
      expect(await pickedInitialPose(page)).toEqual(candidateBeforeRotate);
      expect(distanceBetween(await placeInitialPoseAt(page, probe), probeBefore)).toBeGreaterThan(minimumViewChangeMeters);

      // Shift+右ドラッグは平行移動。注視点が動くので、画面の中心が指す場所が変わる。
      const centerBeforePan = await placeInitialPoseAt(page, center);
      await page.keyboard.down("Shift");
      await dragWith(page, "right", center, { x: -cameraDragPixels, y: 0 });
      await page.keyboard.up("Shift");
      expect(distanceBetween(await placeInitialPoseAt(page, center), centerBeforePan)).toBeGreaterThan(minimumViewChangeMeters);

      // ホイールで近づくと、画面の同じ距離が地図の上では短くなる。
      const centerBeforeZoom = await placeInitialPoseAt(page, center);
      const probeBeforeZoom = await placeInitialPoseAt(page, probe);
      await page.mouse.move(center.x, center.y);
      await page.mouse.wheel(0, wheelNotchDelta);
      await page.mouse.wheel(0, wheelNotchDelta);
      await expect.poll(async () => distanceBetween(await placeInitialPoseAt(page, center), await placeInitialPoseAt(page, probe))).toBeLessThan(distanceBetween(centerBeforeZoom, probeBeforeZoom) * 0.8);
      expect(await countContextMenusNotPrevented(page)).toBe(0);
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
