import { expect, test } from "@playwright/test";

const phoneViewport = { width: 360, height: 740 };

test.use({ viewport: phoneViewport });

// Issue #37: 既定は間引いた /viewer/* のトピックで、欄で元のトピックにも戻せる。
test("幅 360 px の 3D タブで、点群・velodyne・保存地図のトピックの欄が /viewer/* を既定にし、横にはみ出さない", async ({ page }) => {
  await page.goto("/");
  const fields = [
    { label: "点群", value: "/viewer/aligned_scan" },
    { label: "velodyne のトピック", value: "/viewer/velodyne_points" },
    { label: "保存地図", value: "/viewer/map_cloud" },
  ];
  for (const { label, value } of fields) {
    const input = page.getByLabel(label, { exact: true });
    await expect(input).toHaveValue(value);
    const box = await input.boundingBox();
    expect(box).not.toBeNull();
    expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(phoneViewport.width);
  }
  const velodyneTopic = page.getByLabel("velodyne のトピック", { exact: true });
  await page.getByLabel("velodyne を表示", { exact: true }).check();
  const warning = page.locator('[data-control="velodyne-bandwidth-warning"]');
  await expect(warning).toBeHidden();
  await velodyneTopic.fill("/velodyne_points");
  await velodyneTopic.dispatchEvent("change");
  await expect(warning).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
