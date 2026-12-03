// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { topicNames } from "../../src/config.ts";
import { clampMaximumPoints, createControlsForm } from "../../src/panels/3d/controlsForm.ts";

function bandwidthWarning(form: ReturnType<typeof createControlsForm>): HTMLElement {
  const warning = form.root.querySelector<HTMLElement>('[data-control="velodyne-bandwidth-warning"]');
  if (!warning) throw new Error("velodyne の警告が無い");
  return warning;
}

it("点群・velodyne・保存地図の欄の既定は /viewer/* で、元のトピックも候補にある", () => {
  const form = createControlsForm();
  document.body.append(form.root);

  expect(form.pointCloudInput.value).toBe(topicNames.viewerAlignedScan);
  expect(form.velodyneInput.value).toBe(topicNames.viewerVelodynePoints);
  expect(form.mapInput.value).toBe(topicNames.viewerSavedMap);
  const candidates = (input: HTMLInputElement) => [...(input.list?.options ?? [])].map((option) => option.value);
  expect(candidates(form.pointCloudInput)).toEqual([topicNames.viewerAlignedScan, topicNames.alignedScan]);
  expect(candidates(form.velodyneInput)).toEqual([topicNames.viewerVelodynePoints, topicNames.velodynePoints]);
  expect(candidates(form.mapInput)).toEqual([topicNames.viewerSavedMap, topicNames.savedMap]);
  form.root.remove();
});

it("候補の一覧の id はフォームごとに別になる（パネルを開き直しても取り違えない）", () => {
  const first = createControlsForm();
  const second = createControlsForm();
  document.body.append(first.root, second.root);

  expect(first.pointCloudInput.list?.id).toBeTruthy();
  expect(first.pointCloudInput.list).not.toBe(second.pointCloudInput.list);
  first.root.remove();
  second.root.remove();
});

it("velodyne の警告は、スイッチが ON で元の /velodyne_points を選んだときだけ出る", () => {
  const form = createControlsForm();
  const listener = vi.fn();
  form.velodyne.addEventListener("change", listener);
  const warning = bandwidthWarning(form);
  expect(warning.hidden).toBe(true);

  form.velodyne.checked = true;
  form.velodyne.dispatchEvent(new Event("change"));
  expect(warning.hidden).toBe(true);

  form.velodyneInput.value = topicNames.velodynePoints;
  form.velodyneInput.dispatchEvent(new Event("change"));
  expect(warning.hidden).toBe(false);

  form.velodyne.checked = false;
  form.velodyne.dispatchEvent(new Event("change"));
  expect(warning.hidden).toBe(true);
  expect(listener).toHaveBeenCalledTimes(2);
});

it("点数の上限を丸め、範囲外と不正値を扱う", () => {
  expect(clampMaximumPoints("2.9", 5, 10)).toBe(2);
  expect(clampMaximumPoints("-1", 5, 10)).toBe(1);
  expect(clampMaximumPoints("100", 5, 10)).toBe(10);
  expect(clampMaximumPoints("NaN", 5, 10)).toBe(5);
});
