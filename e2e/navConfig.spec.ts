import { expect, test } from "@playwright/test";

const phoneViewport = { width: 360, height: 740 };
const minimumTouchTargetHeight = 44;
const sha256 = "e".repeat(64);

test.use({ viewport: phoneViewport });

test("幅 360 px で、設定ファイルへの保存が確認の画面（変更前 → 変更後）を経て、差分を表示し、nav の起動し直しは別の確認を経る", async ({ page }) => {
  // Arrange
  const posted: { url: string; body: unknown }[] = [];
  await page.route("**/api/services/nav/**", async (route) => {
    const request = route.request();
    if (request.method() === "GET" && request.url().endsWith("/lifecycle")) {
      await route.fulfill({ json: { nodes: { controller_node: "active", safety_gate_node: "active" }, all_active: true } });
      return;
    }
    if (request.method() === "GET") {
      await route.fulfill({
        json: {
          sha256, writable: true, unreadable: [],
          values: { controller_node: { v_max: 0.3 }, obstacle_monitor: { stop_zone_x_m: 0.3 } },
          sources: { controller_node: { v_max: "robot.yaml" }, obstacle_monitor: { stop_zone_x_m: "robot.yaml" } },
        },
      });
      return;
    }
    posted.push({ url: new URL(request.url()).pathname, body: request.postData() === null ? null : request.postDataJSON() });
    await route.fulfill({
      json: request.url().endsWith("/config")
        ? { ok: true, backup: null, is_created: true, sha256, diff: "-    v_max: 0.3\n+    v_max: 0.50\n", changes: [{ node: "controller_node", name: "v_max", before: 0.3, after: 0.5 }] }
        : { ok: true },
    });
  });
  await page.addInitScript(() => {
    localStorage.setItem("tsukuchalle-viewer.selectedTab", "parameters");
  });
  await page.goto("/");
  const saveButton = page.locator('[data-nav-config="save"]');
  const input = page.locator('[data-nav-config="v_max-input"]');
  await expect(page.locator('[data-nav-config="v_max-file"]')).toContainText("0.30 m/s（robot.yaml）");

  // Assert（スイッチが無効のあいだは押せない。横にはみ出さず、触れる大きさ）
  await input.scrollIntoViewIfNeeded();
  await input.fill("0.5");
  await expect(saveButton).toBeDisabled();
  await expect(page.locator('[data-nav-config="reason"]')).toContainText("書き込みのスイッチが無効");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  for (const selector of ['[data-nav-config="v_max-input"]', '[data-nav-config="save"]', '[data-nav-config="restart"]']) {
    await page.locator(selector).scrollIntoViewIfNeeded();
    const box = await page.locator(selector).boundingBox();
    expect((box?.x ?? -1) + (box?.width ?? Infinity)).toBeLessThanOrEqual(phoneViewport.width);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(minimumTouchTargetHeight);
  }

  // Act（保存）
  await page.locator('[data-control="write-switch"]').check();
  await saveButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("経路をたどるときの最大の速さ: 0.30 m/s → 0.50 m/s");
  await expect(dialog).toContainText("起動し直すとロボットは止まります");
  await expect(dialog).toContainText("robot.local.yaml に書きます（robot.yaml は書きません）");
  expect(posted).toEqual([]);
  await dialog.getByRole("button", { name: "保存する" }).click();

  // Assert
  await expect(page.locator('[data-nav-config="diff"]')).toContainText("+    v_max: 0.50");
  await expect(page.locator('[data-nav-config="result"]')).toContainText("robot.local.yaml を新しく作りました");
  expect(posted).toEqual([{ url: "/api/services/nav/config", body: { base_sha256: sha256, changes: [{ node: "controller_node", name: "v_max", value: 0.5 }] } }]);

  // Act（起動し直し）
  await page.locator('[data-nav-config="restart"]').scrollIntoViewIfNeeded();
  await page.locator('[data-nav-config="restart"]').click();
  await expect(page.getByRole("dialog")).toContainText("ロボットは止まります");
  await page.getByRole("dialog").getByRole("button", { name: "取り消し" }).click();
  expect(posted).toHaveLength(1);
  await page.locator('[data-nav-config="restart"]').click();
  await page.getByRole("dialog").getByRole("button", { name: "起動し直す" }).click();
  await expect.poll(() => posted.map((entry) => entry.url)).toEqual(["/api/services/nav/config", "/api/services/nav/restart"]);
  await expect(page.locator('[data-nav-config="result"]')).toContainText("すべてのノードが active です", { timeout: 15_000 });
  for (const control of ["stop", "pause"]) {
    await expect(page.locator(`[data-control="${control}"]`)).toBeInViewport({ ratio: 1 });
  }
});
