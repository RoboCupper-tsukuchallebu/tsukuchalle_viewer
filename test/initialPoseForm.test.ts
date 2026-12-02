import { describe, expect, test } from "vitest";
import { applyPick, emptyPoseFormState, parsePoseForm, refreshHeightForPosition, zSourceTexts } from "../src/panels/initialPose/poseForm.ts";

const filled = { ...emptyPoseFormState(), x: "1.5", y: "-2", z: "40.25" };

describe("初期位置の入力", () => {
  test("yaw 未指定のままなら yaw は undefined、指定すれば度からラジアンになる", () => {
    expect(parsePoseForm(filled)).toEqual({ isValid: true, pose: { x: 1.5, y: -2, z: 40.25, yawRadians: undefined } });

    const parsed = parsePoseForm({ ...filled, isYawSpecified: true, yawDegrees: "180" });

    expect(parsed).toEqual({ isValid: true, pose: { x: 1.5, y: -2, z: 40.25, yawRadians: Math.PI } });
  });

  test("z が空のときは 0 にせず、入力を求める", () => {
    const parsed = parsePoseForm({ ...filled, z: "" });

    expect(parsed.isValid).toBe(false);
    expect(parsed).toMatchObject({ reason: expect.stringContaining("z を入れてください") as unknown });
  });

  test.each([{ x: "" }, { y: "abc" }, { isYawSpecified: true, yawDegrees: "" }])("値が足りない・数でない入力 %j は無効", (override) => {
    expect(parsePoseForm({ ...filled, ...override }).isValid).toBe(false);
  });

  test("押しただけの候補は位置を入れ、入力済みの yaw の指定を保ち、地図の高さがあれば z を置き換える", () => {
    const withYaw = { ...filled, isYawSpecified: true, yawDegrees: "37" };

    const next = applyPick(withYaw, { x: 10, y: 20.123, yawRadians: undefined, groundHeight: 41.5 }, { z: 3, frame: "base_footprint" });

    expect(next).toMatchObject({ x: "10.00", y: "20.12", z: "41.50", isYawSpecified: true, yawDegrees: "37" });
    expect(next.zSource).toContain("地図の点群");
  });

  test("yaw を指定していなければ、押しただけでも未指定のまま", () => {
    expect(applyPick(filled, { x: 1, y: 2, yawRadians: undefined, groundHeight: undefined }, undefined).isYawSpecified).toBe(false);
  });

  test("ドラッグの候補は向きを指定にして度で入れる", () => {
    const next = applyPick(filled, { x: 0, y: 0, yawRadians: Math.PI / 2, groundHeight: undefined }, undefined);

    expect(next).toMatchObject({ isYawSpecified: true, yawDegrees: "90.0", z: "40.25" });
  });

  test("地図の高さが無ければ、z が空のときだけ前回の自己位置の z を使う", () => {
    const pick = { x: 0, y: 0, yawRadians: undefined, groundHeight: undefined };

    const lastPose = { z: 12.3456, frame: "base_footprint" };

    expect(applyPick(emptyPoseFormState(), pick, lastPose)).toMatchObject({ z: "12.35", zSource: "前回の自己位置の z（base_footprint）" });
    expect(applyPick(filled, pick, lastPose).z).toBe("40.25");
    expect(applyPick(emptyPoseFormState(), pick, undefined).z).toBe("");
  });
});

describe("x, y を変えたあとの z", () => {
  const decidedByMap = { ...filled, zSource: zSourceTexts.map };

  test("地図の高さで決めた z は、新しい位置の高さで取り直す", () => {
    expect(refreshHeightForPosition(decidedByMap, 43.126)).toMatchObject({ z: "43.13", zSource: zSourceTexts.map });
  });

  test("新しい位置に地図の点が無ければ z は残し、前の位置の値だと表示する", () => {
    expect(refreshHeightForPosition(decidedByMap, undefined)).toMatchObject({ z: "40.25", zSource: zSourceTexts.moved });
  });

  test("自分で入れた z（決めた方法の表示が無い）は上書きしない", () => {
    expect(refreshHeightForPosition(filled, 43)).toEqual(filled);
  });

  test("x か y がまだ数でなければ何もしない", () => {
    expect(refreshHeightForPosition({ ...decidedByMap, y: "" }, 43)).toEqual({ ...decidedByMap, y: "" });
  });

  test("base_link の z を予備に使うときは、ずれうることを表示する", () => {
    const next = applyPick(emptyPoseFormState(), { x: 0, y: 0, yawRadians: undefined, groundHeight: undefined }, { z: 1, frame: "base_link" });

    expect(next.zSource).toContain("base_link");
    expect(next.zSource).toContain("ずれうる");
  });
});
