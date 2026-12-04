import { describe, expect, test, it } from "vitest";
import { missionFeedbackText, missionResultText } from "../src/control/missionResultText.ts";

test("成功した結果と到達数を表示する", () => {
  expect(missionResultText({ status: 4, success: true, message: "完了", reached_count: 2 }))
    .toContain("成功（SUCCEEDED）、処理: 成功、到達数: 2、メッセージ: 完了");
});

test("中断の理由を表示する", () => {
  expect(missionResultText({ status: 6, success: false, message: "障害物", reached_count: 1 }))
    .toContain("中断（ABORTED）、処理: 失敗、到達数: 1、メッセージ: 障害物");
});

describe("feedback の state の説明（Issue #108）", () => {
  const textOf = (state: string) => missionFeedbackText({ state, current_waypoint_index: 1, distance_to_waypoint_m: 0, is_blocked: false });

  it("WAITING・ALIGNING・PAUSED は、何をしている状態かを添える", () => {
    expect(textOf("WAITING")).toMatch(/^状態: WAITING（到着した点で待機中）、/);
    expect(textOf("ALIGNING")).toMatch(/^状態: ALIGNING（到着した点で向きを合わせています）、/);
    expect(textOf("PAUSED")).toMatch(/^状態: PAUSED（一時停止中）、/);
    expect(textOf("MANUAL")).toMatch(/^状態: MANUAL（手動区間。パッドの X で自動に戻ります）、/);
  });

  it("ほかの state と知らない state は、そのまま出す", () => {
    expect(textOf("FOLLOWING")).toMatch(/^状態: FOLLOWING、/);
    expect(textOf("SOMETHING_NEW")).toMatch(/^状態: SOMETHING_NEW、/);
  });
});
