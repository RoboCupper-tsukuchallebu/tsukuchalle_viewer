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
  await expect(page.locator('[data-control="map-save-notice"]')).toContainText("data/maps/<名前>/");
  await expect(page.getByLabel("設定")).toBeInViewport();
  // 長い選択肢の名前でも、ページが横にはみ出さない。
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('[data-control="write-switch"]').check();
  await page.getByRole("button", { name: "起動", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("data/map は上書きしません");
  expect(startBodies).toHaveLength(0);
  await page.getByRole("dialog").getByRole("button", { name: "起動" }).click();
  await expect.poll(() => startBodies).toEqual([{ mode: "mapping", params: "indoor" }]);
  await expect(page.locator('[data-control="stop"]')).toBeInViewport();
});

test("幅 360 px で地図作成の停止は保存の流れで確認を出し、保存が終わってから停止を送る", async ({ page }) => {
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
      if (request.url().endsWith("/save_map")) { saveMapState = "running"; setTimeout(() => { saveMapState = "succeeded"; }, 3000); await route.fulfill({ status: 202, json: { ok: true } }); }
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
  const confirm = dialog.getByRole("button", { name: "ループクロージャ付きで保存してから止める" });
  await expect(dialog.locator('input[type="checkbox"]')).toHaveCount(0);
  await expect(dialog).toContainText("loop_closure_enabled");
  await expect(confirm).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(posted).toEqual([]);
  await confirm.click();
  await expect(page.locator('[data-control="save-map-status"]')).toContainText("地図を保存しています");
  await expect.poll(() => posted, { timeout: 10_000 }).toEqual(["/api/services/localization/save_map", "/api/services/localization/stop"]);
  await expect(page.locator('[data-control="stop"]')).toBeInViewport();
});

test("幅 360 px で地図作成の停止に名前を付けて保存し、保存した地図の一覧から「この地図を使う」を確認を経て送る", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const posted: { path: string; body: unknown }[] = [];
  let mode = "mapping";
  let saveMapState = "idle";
  const localization = () => ({
    id: "localization", running: true, started_at: "2026-12-04T00:00:00Z", image_tag: "example", mode, params: "indoor",
    save_map: saveMapState === "idle"
      ? { state: "idle", message: null, loop_closures: null, elapsed_seconds: null, saved_directory: null }
      : { state: "succeeded", message: "saved 5 keyframes to /data/maps/course_A; loop closures: 2; 3.0 s", loop_closures: "2", elapsed_seconds: 3, saved_directory: "/data/maps/course_A" },
  });
  const maps = { maps: [{ name: "course_A", modified_at: "2026-12-04T00:10:00Z", is_replaced: false, has_map_pcd: true, has_map_yaml: true }] };
  await page.route("**/api/services**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      posted.push({ path, body: request.postData() === null ? null : request.postDataJSON() });
      if (path.endsWith("/save_map")) { saveMapState = "succeeded"; await route.fulfill({ status: 202, json: { ok: true } }); }
      else if (path.endsWith("/use_map")) await route.fulfill({ json: { ok: true, message: "using the saved map course_A: reloaded", replaced_directory: "/data/maps/map-20261204-0915-replaced" } });
      else await route.fulfill({ json: { ok: true } });
    } else if (path === "/api/services/maps") {
      await route.fulfill({ json: maps });
    } else {
      await route.fulfill({ json: [localization()] });
    }
  });
  await page.goto("/");
  await page.getByRole("tab", { name: "サービス" }).click();
  await page.locator('[data-control="write-switch"]').check();
  const nameField = page.locator('[data-control="map-save-name"]');
  await expect(nameField).toBeInViewport();
  await expect(page.locator('[data-control="map-save-overwrite"]')).not.toBeChecked();
  await nameField.fill("course_A");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("main").getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("data/maps/course_A/");
  await page.getByRole("dialog").getByRole("button", { name: "ループクロージャ付きで保存してから止める" }).click();
  await expect.poll(() => posted.map((entry) => entry.path), { timeout: 10_000 }).toEqual(["/api/services/localization/save_map", "/api/services/localization/stop"]);
  expect(posted[0]?.body).toEqual({ name: "course_A", overwrite: false });
  await expect(page.getByRole("main").getByRole("status").first()).toContainText("保存先: /data/maps/course_A");

  // 自己位置推定で動いているときに、保存した地図を使う。
  mode = "localization"; saveMapState = "idle";
  await page.getByRole("button", { name: "地図の一覧を読み込む" }).click();
  const useButton = page.getByRole("button", { name: "この地図を使う" });
  await expect(useButton).toBeEnabled();
  await useButton.scrollIntoViewIfNeeded();
  await expect(useButton).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await useButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("data/maps/course_A/ を data/map に入れて");
  await expect(dialog).toContainText("走行中は使わないでください");
  expect(posted).toHaveLength(2);
  await dialog.getByRole("button", { name: "この地図を使う" }).click();
  await expect.poll(() => posted.map((entry) => entry.path)).toContain("/api/services/localization/use_map");
  expect(posted[2]?.body).toEqual({ name: "course_A" });
  await expect(page.locator('[data-control="saved-maps-status"]')).toContainText("/data/maps/map-20261204-0915-replaced");
  await expect(page.locator('[data-control="stop"]')).toBeInViewport();
});
