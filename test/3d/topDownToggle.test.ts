// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { bindTopDownToggle, topDownButtonTexts } from "../../src/panels/3d/topDownToggle.ts";
import { isTopDownView, setInitialPoseMode, setTopDownView } from "../../src/panels/3d/viewApi.ts";

let button: HTMLButtonElement;
let applyView: ReturnType<typeof vi.fn<(isTopDown: boolean) => void>>;
let release: () => void;

beforeEach(() => {
  button = document.createElement("button");
  applyView = vi.fn<(isTopDown: boolean) => void>();
  release = bindTopDownToggle(button, applyView);
});

afterEach(() => {
  release();
  setInitialPoseMode(false);
  setTopDownView(false);
});

describe("上から見る表示の切り替え", () => {
  test("ボタンで切り替わり、文字と aria-pressed が変わる", () => {
    expect(button.textContent).toBe(topDownButtonTexts.off);

    button.click();

    expect(isTopDownView()).toBe(true);
    expect(applyView).toHaveBeenLastCalledWith(true);
    expect(button.textContent).toBe(topDownButtonTexts.on);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  test("初期位置のモードに入ると上から見る表示になり、出ると 3D に戻る", () => {
    setInitialPoseMode(true);
    expect(isTopDownView()).toBe(true);

    setInitialPoseMode(false);
    expect(isTopDownView()).toBe(false);
  });

  test("もともと上から見ていたら、モードを出ても上から見たまま", () => {
    button.click();
    setInitialPoseMode(true);

    setInitialPoseMode(false);

    expect(isTopDownView()).toBe(true);
  });

  test("モード中に手で 3D に戻したら、その選択を残す（モードを出ても切り替えない）", () => {
    setInitialPoseMode(true);
    button.click();
    expect(isTopDownView()).toBe(false);
    button.click();

    setInitialPoseMode(false);

    expect(isTopDownView()).toBe(true);
  });
});
