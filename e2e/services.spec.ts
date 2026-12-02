import { expect, test } from "@playwright/test";

test("幅 360 px でサービスの確認画面を経て起動する", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  let actions = 0;
  await page.route("**/api/services**", async (route) => {
    if (route.request().method() === "POST") { actions += 1; await route.fulfill({ json: { ok: true } }); }
    else await route.fulfill({ json: [{ id: "drive", running: false, started_at: null, image_tag: "example" }] });
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "サービス" }).click();
  const start = page.getByRole("button", { name: "起動", exact: true });
  await expect(start).toBeDisabled();
  await page.locator('[data-control="write-switch"]').check();
  await start.click();
  await expect(page.getByRole("dialog")).toContainText("モーターはゲームパッドの Start まで動かない");
  expect(actions).toBe(0);
  await page.getByRole("dialog").getByRole("button", { name: "起動" }).click();
  await expect.poll(() => actions).toBe(1);
  await expect(page.locator('[data-control="stop"]')).toBeInViewport();
  await expect(page.locator('[data-control="pause"]')).toBeInViewport();
});

test("幅 360 px で localization のモードと設定を選び、確認画面を経て識別子を送る", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const startBodies: unknown[] = [];
  await page.route("**/api/services**", async (route) => {
    if (route.request().method() === "POST") {
      startBodies.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true } });
    } else {
      await route.fulfill({ json: [{ id: "localization", running: false, started_at: null, image_tag: null, mode: null, params: null }] });
    }
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "サービス" }).click();
  await page.getByLabel("モード").selectOption("mapping");
  await page.getByLabel("設定").selectOption("indoor");
  await expect(page.locator('[data-control="map-overwrite-notice"]')).toContainText("data/map");
  await expect(page.getByLabel("設定")).toBeInViewport();
  // 長い選択肢の名前でも、ページが横にはみ出さない。
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('[data-control="write-switch"]').check();
  await page.getByRole("button", { name: "起動", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("止めると data/map の地図が上書きされます。");
  expect(startBodies).toHaveLength(0);
  await page.getByRole("dialog").getByRole("button", { name: "起動" }).click();
  await expect.poll(() => startBodies).toEqual([{ mode: "mapping", params: "indoor" }]);
  await expect(page.locator('[data-control="stop"]')).toBeInViewport();
});

test("幅 360 px で地図作成の停止に「保存してから止める」を出し、保存が終わってから停止を送る", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const posted: string[] = [];
  let saveMapState = "idle";
  const localization = () => ({
    id: "localization", running: true, started_at: "2026-12-02T00:00:00Z", image_tag: "example", mode: "mapping", params: "indoor",
    save_map: saveMapState === "idle"
      ? { state: "idle", message: null, loop_closures: null, elapsed_seconds: null }
      : { state: saveMapState, message: "saved 5 keyframes, 100 map points to /data/map; loop closures: 2; 3.0 s", loop_closures: "2", elapsed_seconds: 3 },
  });
  await page.route("**/api/services**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      posted.push(new URL(request.url()).pathname);
      if (request.url().endsWith("/save_map")) { saveMapState = "running"; setTimeout(() => { saveMapState = "succeeded"; }, 1000); await route.fulfill({ status: 202, json: { ok: true } }); }
      else await route.fulfill({ json: { ok: true } });
    } else {
      await route.fulfill({ json: [localization()] });
    }
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "サービス" }).click();
  await page.locator('[data-control="write-switch"]').check();
  await page.getByRole("main").getByRole("button", { name: "停止", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const checkbox = dialog.locator('[data-control="confirm-checkbox"]');
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeInViewport();
  await expect(dialog.getByRole("button", { name: "停止" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(posted).toEqual([]);
  await dialog.getByRole("button", { name: "停止" }).click();
  await expect(page.getByRole("main").locator('[role="status"]')).toContainText("地図を保存しています");
  await expect.poll(() => posted, { timeout: 10_000 }).toEqual(["/api/services/localization/save_map", "/api/services/localization/stop"]);
  await expect(page.locator('[data-control="stop"]')).toBeInViewport();
});
