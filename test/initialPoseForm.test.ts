import { describe, expect, test } from "vitest";
import { applyPick, emptyPoseFormState, parsePoseForm } from "../src/panels/initialPose/poseForm.ts";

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

  test("押しただけの候補は位置を入れて yaw を未指定に戻し、地図の高さがあれば z を置き換える", () => {
    const next = applyPick({ ...filled, isYawSpecified: true }, { x: 10, y: 20.123, yawRadians: undefined, groundHeight: 41.5 }, 3);

    expect(next).toMatchObject({ x: "10.00", y: "20.12", z: "41.50", isYawSpecified: false });
    expect(next.zSource).toContain("地図の点群");
  });

  test("ドラッグの候補は向きを指定にして度で入れる", () => {
    const next = applyPick(filled, { x: 0, y: 0, yawRadians: Math.PI / 2, groundHeight: undefined }, undefined);

    expect(next).toMatchObject({ isYawSpecified: true, yawDegrees: "90.0", z: "40.25" });
  });

  test("地図の高さが無ければ、z が空のときだけ前回の自己位置の z を使う", () => {
    const pick = { x: 0, y: 0, yawRadians: undefined, groundHeight: undefined };

    expect(applyPick(emptyPoseFormState(), pick, 12.3456)).toMatchObject({ z: "12.35", zSource: expect.stringContaining("前回") as unknown });
    expect(applyPick(filled, pick, 12.3456).z).toBe("40.25");
    expect(applyPick(emptyPoseFormState(), pick, undefined).z).toBe("");
  });
});
