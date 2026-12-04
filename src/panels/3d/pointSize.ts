// 3D の点の大きさ（Issue #45）。点群（と velodyne）と保存地図で別々に選び、ブラウザの localStorage に覚える。
import { pointSizeMeters, storageKeys } from "../../config.ts";
import { readStoredText, writeStoredText } from "../../layout/safeStorage.ts";
import type { CloudLayer } from "./cloudLayer.ts";
import type { CloudLayerId } from "./layers.ts";

/** 欄や localStorage の文字を、点の大きさ（m）にする。空・数でなければ既定、範囲外なら端に丸める。 */
export function clampPointSize(text: string): number {
  const value = Number(text);
  if (!text.trim() || !Number.isFinite(value)) return pointSizeMeters.default;
  return Math.max(pointSizeMeters.minimum, Math.min(pointSizeMeters.maximum, value));
}

/**
 * 点の大きさの欄。覚えた値（無ければ既定）で始める。
 * 打っている途中（input）でも、描き直すのと同じ丸めた値をすぐ覚える。欄には書き戻さない（「0.」と打った途中で 0.01 に変わらないように）。
 * 確定（change）したときは、丸めた値を欄にも戻す。
 */
export function createPointSizeInput(storageKey: (typeof storageKeys)["pointSize" | "mapPointSize"]): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "number";
  input.min = String(pointSizeMeters.minimum);
  input.max = String(pointSizeMeters.maximum);
  input.step = String(pointSizeMeters.step);
  input.value = String(clampPointSize(readStoredText(storageKey) ?? ""));
  input.addEventListener("input", () => {
    writeStoredText(storageKey, String(clampPointSize(input.value)));
  });
  input.addEventListener("change", () => {
    const size = clampPointSize(input.value);
    input.value = String(size);
    writeStoredText(storageKey, String(size));
  });
  return input;
}

/** 欄の大きさを点群の層に反映する。点群と velodyne は点群の大きさ、保存地図は地図の大きさ。 */
export function applyPointSizes(
  form: { pointSize: HTMLInputElement; mapPointSize: HTMLInputElement },
  layers: ReadonlyMap<CloudLayerId, CloudLayer>,
): void {
  const cloudSize = clampPointSize(form.pointSize.value);
  const mapSize = clampPointSize(form.mapPointSize.value);
  layers.forEach((layer, id) => {
    layer.setPointSize(id === "savedMap" ? mapSize : cloudSize);
  });
}
