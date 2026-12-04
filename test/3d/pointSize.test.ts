// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { pointSizeMeters, storageKeys } from "../../src/config.ts";
import { CloudLayer } from "../../src/panels/3d/cloudLayer.ts";
import { createControlsForm } from "../../src/panels/3d/controlsForm.ts";
import { applyPointSizes, clampPointSize } from "../../src/panels/3d/pointSize.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

function changeValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("change"));
}

describe("clampPointSize", () => {
  it.each([
    ["0.2", 0.2],
    ["0", pointSizeMeters.minimum],
    ["-1", pointSizeMeters.minimum],
    ["100", pointSizeMeters.maximum],
    ["", pointSizeMeters.default],
    ["abc", pointSizeMeters.default],
    ["Infinity", pointSizeMeters.default],
  ])("「%s」は %f", (text, expected) => {
    expect(clampPointSize(text)).toBe(expected);
  });

  it("既定の大きさは、今までの大きさ（0.08 m）", () => {
    expect(pointSizeMeters.default).toBe(0.08);
  });
});

describe("3D の点の大きさの欄", () => {
  it("覚えた値が無ければ、点群・地図とも既定の大きさ", () => {
    const form = createControlsForm();

    expect(Number(form.pointSize.value)).toBe(pointSizeMeters.default);
    expect(Number(form.mapPointSize.value)).toBe(pointSizeMeters.default);
  });

  it("覚えた値（点群と地図で別々）を読み、範囲外・数でない値は使わない", () => {
    localStorage.setItem(storageKeys.pointSize, "0.15");
    localStorage.setItem(storageKeys.mapPointSize, "not a number");

    const form = createControlsForm();

    expect(Number(form.pointSize.value)).toBe(0.15);
    expect(Number(form.mapPointSize.value)).toBe(pointSizeMeters.default);
  });

  it("変えると範囲に丸めて欄に戻し、localStorage に覚える", () => {
    const form = createControlsForm();

    changeValue(form.mapPointSize, "5");

    expect(Number(form.mapPointSize.value)).toBe(pointSizeMeters.maximum);
    expect(localStorage.getItem(storageKeys.mapPointSize)).toBe(String(pointSizeMeters.maximum));
    expect(localStorage.getItem(storageKeys.pointSize)).toBeNull();
  });

  it("打っている途中（input）でも、丸めた値をすぐ覚える。欄の文字は書き換えない", () => {
    const form = createControlsForm();

    form.pointSize.value = "0.";
    form.pointSize.dispatchEvent(new Event("input"));
    expect(form.pointSize.value).toBe("0.");
    expect(localStorage.getItem(storageKeys.pointSize)).toBe(String(pointSizeMeters.minimum));

    form.pointSize.value = "0.25";
    form.pointSize.dispatchEvent(new Event("input"));
    expect(localStorage.getItem(storageKeys.pointSize)).toBe("0.25");
    expect(localStorage.getItem(storageKeys.mapPointSize)).toBeNull();
  });

  it("localStorage が使えなくても、既定の大きさで動き、変えられる", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });

    const form = createControlsForm();
    changeValue(form.pointSize, "0.3");

    expect(Number(form.pointSize.value)).toBe(0.3);
  });
});

describe("applyPointSizes", () => {
  it("点群と velodyne には点群の大きさ、保存地図には地図の大きさを使う", () => {
    const layers = new Map([["pointCloud", new CloudLayer(1)], ["velodyne", new CloudLayer(1)], ["savedMap", new CloudLayer(1)]] as const);
    const form = createControlsForm();
    form.pointSize.value = "0.2";
    form.mapPointSize.value = "0.03";

    applyPointSizes(form, layers);

    expect(layers.get("pointCloud")?.object.material.size).toBe(0.2);
    expect(layers.get("velodyne")?.object.material.size).toBe(0.2);
    expect(layers.get("savedMap")?.object.material.size).toBe(0.03);
  });

  it("CloudLayer の点の大きさは、作った時点では既定の大きさ", () => {
    expect(new CloudLayer(1).object.material.size).toBe(pointSizeMeters.default);
  });
});
