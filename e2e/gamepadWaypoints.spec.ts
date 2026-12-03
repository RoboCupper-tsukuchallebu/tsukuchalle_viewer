import { expect, test, type Page } from "@playwright/test";
import { FakeFoxgloveServer, sampleChannel } from "../test/support/fakeFoxgloveServer.ts";

const topic = "/lightnav/gamepad_waypoints";
const channelId = 71;
const switchLabel = "ゲームパッドの waypoint を表示";
const header = { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" };
let server: FakeFoxgloveServer;

test.use({ viewport: { width: 1280, height: 900 } });
test.beforeEach(async () => {
  server = await FakeFoxgloveServer.start();
});
test.afterEach(async () => {
  await server.stop();
});

type Subscription = { id: number; channelId: number };
const subscriptions = () => server.jsonReceived("subscribe").flatMap((message) => message["subscriptions"] as Subscription[]);

function pathFrame(subscriptionId: number, pointCount: number): Buffer {
  const poses = Array.from({ length: pointCount }, (_, index) => ({ header, pose: { position: { x: index * 2, y: index % 2, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }));
  const frameHeader = Buffer.alloc(13);
  frameHeader.writeUInt8(1, 0);
  frameHeader.writeUInt32LE(subscriptionId, 1);
  return Buffer.concat([frameHeader, Buffer.from(JSON.stringify({ header, poses }))]);
}

async function openThreeDimensionalPanel(page: Page): Promise<void> {
  await page.addInitScript(() => { localStorage.setItem("tsukuchalle-viewer.selectedTab", "3d"); });
  await page.goto(`/?ws=${encodeURIComponent(server.url)}`);
  await expect.poll(() => server.sockets.length).toBeGreaterThan(0);
  server.sendJson({ op: "advertise", channels: [{ ...sampleChannel, id: channelId, topic, schemaName: "nav_msgs/msg/Path" }] });
}

test("既定で購読し、Path を受けても形式の警告を出さない。OFF にしても、Waypoints パネルが購読しているので購読は続く（書き込み用の接続は開かない）", async ({ page }) => {
  await openThreeDimensionalPanel(page);
  await expect.poll(() => subscriptions().find((subscription) => subscription.channelId === channelId)).toBeDefined();
  const subscription = subscriptions().find((candidate) => candidate.channelId === channelId);
  const statusArea = page.locator(".panel-3d [role=status]").first();

  server.sendBinary(pathFrame(subscription?.id ?? 0, 3));
  await expect(page.getByLabel(switchLabel)).toBeChecked();
  await expect(statusArea).not.toContainText("形式を読めません");
  await expect(statusArea).not.toContainText("ゲームパッドの waypoint");

  server.sendBinary(pathFrame(subscription?.id ?? 0, 0));
  await expect(statusArea).not.toContainText("形式を読めません");

  await page.getByLabel(switchLabel).uncheck();
  // OFF のあとも購読が続いていることは、新しい Path が届いて取り込みの表示が変わることで確かめる（時間待ちの否定確認にしない）。
  server.sendBinary(pathFrame(subscription?.id ?? 0, 4));
  await expect(page.locator('[data-role="gamepad-import-received"]')).toContainText("4 点");
  expect(server.jsonReceived("unsubscribe")).toHaveLength(0);
  expect(server.sockets).toHaveLength(1);
});

const importButtonLabel = "ゲームパッドの点を取り込む";
const waypointRows = (page: Page) => page.locator(".panel-waypoints li");

test("Waypoints パネルに取り込める。3D の購読と共有し（購読は 1 回）、3D のスイッチを切っても購読は続く。書き込み用の接続は開かない", async ({ page }) => {
  await openThreeDimensionalPanel(page);
  const importButton = page.getByRole("button", { name: importButtonLabel });
  await expect(importButton).toBeDisabled();
  await expect(page.locator(".panel-waypoints")).toContainText("まだ受け取っていません");
  await expect(page.locator(".panel-waypoints")).toContainText("refine_waypoints");

  await expect.poll(() => subscriptions().filter((subscription) => subscription.channelId === channelId)).toHaveLength(1);
  const subscription = subscriptions().find((candidate) => candidate.channelId === channelId);
  server.sendBinary(pathFrame(subscription?.id ?? 0, 3));
  await expect(importButton).toBeEnabled();

  await page.getByLabel(switchLabel).uncheck();
  server.sendBinary(pathFrame(subscription?.id ?? 0, 3));
  await expect(page.locator('[data-role="gamepad-import-received"]')).toContainText("3 点・0 秒前に受信");
  expect(server.jsonReceived("unsubscribe")).toHaveLength(0);

  await importButton.click();
  await expect(waypointRows(page)).toHaveCount(3);
  await expect(page.locator('.panel-waypoints li input[data-coordinate="x"]').nth(1)).toHaveValue("2.00");
  await expect(page.locator(".panel-waypoints li input[type=number]:not([data-coordinate])").first()).toHaveValue("0");
  expect(subscriptions().filter((candidate) => candidate.channelId === channelId)).toHaveLength(1);
  expect(server.sockets).toHaveLength(1);

  await importButton.click();
  await expect(page.locator('[role="dialog"]')).toBeVisible();
  await page.locator('[data-role="cancel"]').click();
  await expect(waypointRows(page)).toHaveCount(3);
});

test("タブを開き直すと前回の点は取り込めず、再送が届けば取り込める。サービスが止まると押せなくなり、再 advertise と再送で戻る", async ({ page }) => {
  await openThreeDimensionalPanel(page);
  const importButton = page.getByRole("button", { name: importButtonLabel });
  await expect.poll(() => subscriptions().filter((subscription) => subscription.channelId === channelId)).toHaveLength(1);
  const first = subscriptions().filter((subscription) => subscription.channelId === channelId)[0];
  server.sendBinary(pathFrame(first?.id ?? 0, 3));
  await expect(importButton).toBeEnabled();

  await page.getByRole("tab", { name: "地図" }).click();
  await expect.poll(() => server.jsonReceived("unsubscribe").flatMap((message) => message["subscriptionIds"] as number[])).toContain(first?.id);
  await page.getByRole("tab", { name: "3D" }).click();
  await expect.poll(() => subscriptions().filter((subscription) => subscription.channelId === channelId)).toHaveLength(2);
  const second = subscriptions().filter((subscription) => subscription.channelId === channelId)[1];
  await expect(importButton).toBeDisabled();
  await expect(page.locator(".panel-waypoints")).toContainText("まだ受け取っていません");
  server.sendBinary(pathFrame(second?.id ?? 0, 2));
  await expect(importButton).toBeEnabled();

  server.sendJson({ op: "unadvertise", channelIds: [channelId] });
  await expect(importButton).toBeDisabled();
  await expect(page.locator(".panel-waypoints")).toContainText("サービスが止まっています");

  server.sendJson({ op: "advertise", channels: [{ ...sampleChannel, id: channelId, topic, schemaName: "nav_msgs/msg/Path" }] });
  await expect.poll(() => subscriptions().filter((subscription) => subscription.channelId === channelId)).toHaveLength(3);
  await expect(importButton).toBeDisabled();
  const third = subscriptions().filter((subscription) => subscription.channelId === channelId)[2];
  server.sendBinary(pathFrame(third?.id ?? 0, 5));
  await expect(importButton).toBeEnabled();
  await expect(page.locator('[data-role="gamepad-import-received"]')).toContainText("5 点");
});
