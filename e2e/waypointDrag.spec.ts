import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeFoxgloveServer, sampleChannel } from "../test/support/fakeFoxgloveServer.ts";

const viewports = [{ name: "幅 360 px", size: { width: 360, height: 740 } }, { name: "デスクトップ", size: { width: 1280, height: 900 } }] as const;
const positionToleranceMeters = 0.05;
const identity = { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
const staticTransformChannelId = 61;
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
  await expect.poll(() => server.jsonReceived("subscribe").flatMap((message) => message["subscriptions"] as { id: number; channelId: number }[]).find((subscription) => subscription.channelId === staticTransformChannelId)).toBeDefined();
  const subscription = server.jsonReceived("subscribe").flatMap((message) => message["subscriptions"] as { id: number; channelId: number }[]).find((candidate) => candidate.channelId === staticTransformChannelId);
  const header = Buffer.alloc(13);
  header.writeUInt8(1, 0);
  header.writeUInt32LE(subscription?.id ?? 0, 1);
  const payload = Buffer.from(JSON.stringify({ transforms: [{ header: { frame_id: "map" }, child_frame_id: "base_link", transform: identity }] }));
  server.sendBinary(Buffer.concat([header, payload]));
  const canvas = page.locator(".view-3d-canvas canvas");
  await expect(canvas).toBeVisible();
  await expect(page.locator(".panel-3d [role=status]").first()).not.toContainText("3D を描けません");
  return canvas;
}

/** 画面に入るところまで送ってから中心を返す（幅 360 px では 3D の下にあるため、クリックは画面の中でないと届かない）。 */
async function centerOf(canvas: Locator): Promise<{ x: number; y: number }> {
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (!box) throw new Error("canvas の位置が取れません");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function waypointPositions(page: Page): Promise<{ x: number; y: number }[]> {
  return page.locator(".panel-waypoints li").evaluateAll((rows) => rows.map((row) => ({
    x: Number(row.querySelector<HTMLInputElement>('input[data-coordinate="x"]')?.value),
    y: Number(row.querySelector<HTMLInputElement>('input[data-coordinate="y"]')?.value),
  })));
}

async function dragMouse(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    test.use({ viewport: viewport.size });

    test("目印をつかんで動かすと、離した時点で位置が変わり、カメラは動かない。つかんでいないドラッグはカメラを回す", async ({ page }) => {
      // Arrange: 中央と、少し離れた位置に点を置く（クリックで置く今の動き）。
      const canvas = await openThreeDimensionalPanel(page);
      const center = await centerOf(canvas);
      const target = { x: center.x + 70, y: center.y - 40 };
      await page.mouse.click(center.x, center.y);
      await page.mouse.click(target.x, target.y);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(2);
      const [first, second] = await waypointPositions(page);
      expect(Math.hypot((first?.x ?? 0), (first?.y ?? 0))).toBeLessThan(0.3);

      // Act: 最初の点をつかんで、2 つ目の点の上まで動かす。
      await dragMouse(page, center, target);

      // Assert: 2 つ目と同じ地面の点に来る（カメラが動いていれば、ずれる）。点は増えない。
      const [moved, untouched] = await waypointPositions(page);
      expect(await page.locator(".panel-waypoints li").count()).toBe(2);
      expect(Math.abs((moved?.x ?? 0) - (second?.x ?? 0))).toBeLessThan(positionToleranceMeters + 0.02);
      expect(Math.abs((moved?.y ?? 0) - (second?.y ?? 0))).toBeLessThan(positionToleranceMeters + 0.02);
      expect(untouched).toEqual(second);

      // つかんでいないところのドラッグは、点を変えずにカメラを回す。
      const before = await canvas.screenshot();
      await dragMouse(page, { x: center.x - 100, y: center.y + 90 }, { x: center.x - 40, y: center.y + 90 });
      expect(await waypointPositions(page)).toEqual([moved, untouched]);
      expect((await canvas.screenshot()).equals(before)).toBe(false);
    });

    test("動かさずに目印を押して離しても、点は増えず位置も変わらない", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const center = await centerOf(canvas);
      await page.mouse.click(center.x, center.y);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(1);
      const before = await waypointPositions(page);

      await page.mouse.click(center.x, center.y);

      expect(await page.locator(".panel-waypoints li").count()).toBe(1);
      expect(await waypointPositions(page)).toEqual(before);
    });

    test("タッチの指の太さ（目印の中心から 20 ピクセル）でもつかめ、マウスではつかめない", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const center = await centerOf(canvas);
      await page.mouse.click(center.x, center.y);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(1);
      const before = await waypointPositions(page);
      const fingerOffset = 20;
      const dragWith = (pointerType: "touch" | "mouse") => canvas.evaluate((element, input) => {
        const fire = (type: string, x: number, y: number) => {
          element.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 7, isPrimary: true, pointerType: input.pointerType, button: 0, bubbles: true, cancelable: true }));
        };
        fire("pointerdown", input.startX, input.startY);
        fire("pointermove", input.startX + 40, input.startY + 30);
        fire("pointermove", input.startX + 80, input.startY + 60);
        fire("pointerup", input.startX + 80, input.startY + 60);
      }, { pointerType, startX: center.x + fingerOffset, startY: center.y });

      await dragWith("mouse");
      expect(await waypointPositions(page), "マウスの半径の外なので、点は動かない").toEqual(before);

      await dragWith("touch");
      const [moved] = await waypointPositions(page);
      expect(Math.hypot((moved?.x ?? 0) - (before[0]?.x ?? 0), (moved?.y ?? 0) - (before[0]?.y ?? 0))).toBeGreaterThan(0.3);
      expect(await page.locator(".panel-waypoints li").count()).toBe(1);
    });

    test("一覧の「この後ろに差し込む」は次の点との中点に 1 点足し、最後の点では押せない（Issue #53）", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const center = await centerOf(canvas);
      await page.mouse.click(center.x, center.y);
      await page.mouse.click(center.x + 70, center.y - 40);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(2);
      const [first, second] = await waypointPositions(page);
      const insertButtons = page.locator('.panel-waypoints button[data-role="insert-after"]');
      await expect(insertButtons.nth(1)).toBeDisabled();

      await insertButtons.first().click();

      const positions = await waypointPositions(page);
      expect(positions).toHaveLength(3);
      expect(positions[0]).toEqual(first);
      expect(positions[2]).toEqual(second);
      expect(positions[1]?.x).toBeCloseTo(((first?.x ?? 0) + (second?.x ?? 0)) / 2, 1);
      expect(positions[1]?.y).toBeCloseTo(((first?.y ?? 0) + (second?.y ?? 0)) / 2, 1);
      await expect(insertButtons.nth(2)).toBeDisabled();
    });

    test("3D で既存の線の近くをクリックすると、末尾ではなくその線の間に差し込む（Issue #53）", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const center = await centerOf(canvas);
      const end = { x: center.x + 120, y: center.y - 60 };
      await page.mouse.click(center.x, center.y);
      await page.mouse.click(end.x, end.y);
      await expect(page.locator(".panel-waypoints li")).toHaveCount(2);
      const [first, second] = await waypointPositions(page);

      await page.mouse.click((center.x + end.x) / 2, (center.y + end.y) / 2);

      const positions = await waypointPositions(page);
      expect(positions).toHaveLength(3);
      expect(positions[0]).toEqual(first);
      expect(positions[2], "最後の点は動かず、新しい点は間に入る").toEqual(second);
      const between = positions[1];
      expect(between?.x).toBeGreaterThan(Math.min(first?.x ?? 0, second?.x ?? 0));
      expect(between?.x).toBeLessThan(Math.max(first?.x ?? 0, second?.x ?? 0));
    });

    test("一覧の x・y の数値を直せて、画面が横にはみ出さない", async ({ page }) => {
      const canvas = await openThreeDimensionalPanel(page);
      const center = await centerOf(canvas);
      await page.mouse.click(center.x, center.y);
      const xInput = page.locator('.panel-waypoints input[data-coordinate="x"]');
      await xInput.fill("4.5");
      await xInput.dispatchEvent("change");
      await expect(page.locator('.panel-waypoints input[data-coordinate="x"]')).toHaveValue("4.50");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
}
