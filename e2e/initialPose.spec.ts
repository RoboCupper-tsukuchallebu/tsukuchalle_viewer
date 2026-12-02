import { expect, test } from "@playwright/test";

const phoneViewport = { width: 360, height: 740 };

test.use({ viewport: phoneViewport });

test("幅 360 px の 3D タブで、初期位置の入力が横にはみ出さず、書き込み接続が無ければ送れない", async ({ page }) => {
  await page.goto("/");
  const send = page.locator('[data-control="initial-pose-send"]');
  await expect(send).toBeVisible();
  await expect(send).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.locator('[data-control="initial-pose-x"]').fill("1.5");
  await page.locator('[data-control="initial-pose-y"]').fill("-2");
  // z が空のときは 0 を入れず、入力を求める。
  await expect(page.locator('[data-control="initial-pose-validation"]')).toContainText("z を入れてください");
  await page.locator('[data-control="initial-pose-z"]').fill("40.5");
  await expect(page.locator('[data-control="initial-pose-validation"]')).toHaveText("");

  // スイッチを有効にしても、書き込み接続が無い（この試験には bridge が無い）ので送れない。
  await page.locator('[data-control="write-switch"]').check();
  await expect(send).toBeDisabled();
  for (const selector of ['[data-control="initial-pose-x"]', '[data-control="initial-pose-z"]', '[data-control="initial-pose-mode"]', '[data-control="initial-pose-send"]']) {
    const box = await page.locator(selector).boundingBox();
    expect(box).not.toBeNull();
    expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(phoneViewport.width);
  }
});
