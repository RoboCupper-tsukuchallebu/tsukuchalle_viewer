import { describe, expect, it } from "vitest";
import { describeStart, describeStartChangeFromSent, describeStartDecision } from "../src/panels/waypoints/missionConfirmation.ts";

const point = { x: 0, y: 0, arrival_radius_m: 0 };

describe("describeStart", () => {
  it.each([
    [0, "開始: 1 番目から（飛ばす点なし）"],
    [1, "開始: 2 番目から（1 番目の 1 点を飛ばします）"],
    [4, "開始: 5 番目から（1〜4 番目の 4 点を飛ばします）"],
  ])("start_index %i は「%s」", (startIndex, expected) => {
    expect(describeStart(startIndex)).toBe(expected);
  });
});

describe("describeStartChangeFromSent", () => {
  it("一度も送っていない・前回と同じなら、何も出さない", () => {
    expect(describeStartChangeFromSent(undefined, 2)).toEqual([]);
    expect(describeStartChangeFromSent({ points: [point], startIndex: 0 }, 0)).toEqual([]);
  });

  it("前回と違えば、前回と今回の番号（1 始まり）を出す", () => {
    expect(describeStartChangeFromSent({ points: [point, point], startIndex: 0 }, 1)).toEqual(["走り始める点の変更: 前回 1 番目 → 今回 2 番目"]);
  });
});

describe("describeStartDecision", () => {
  it("自動なら理由を、手で選んでいればそう出す", () => {
    expect(describeStartDecision({ isAutomatic: true, startIndex: 2, isPoseKnown: true, reason: "理由" })).toBe("開始の決め方: 自動。理由");
    expect(describeStartDecision({ isAutomatic: false })).toBe("開始の決め方: 手で選んだ番号");
  });
});
