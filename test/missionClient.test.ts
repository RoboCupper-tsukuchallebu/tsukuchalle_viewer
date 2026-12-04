import { describe, expect, test } from "vitest";
import { createGoal, MissionClient } from "../src/control/missionClient.ts";

describe("mission requests", () => {
  test("UUID と waypoint の順序・半径", () => {
    const points = [{ x: 1, y: 2, arrival_radius_m: 0.5 }, { x: 3, y: 4, arrival_radius_m: 0 }];
    const first = createGoal(points); const second = createGoal(points);
    expect(first.goal_id.uuid).toHaveLength(16);
    expect(first.goal_id.uuid).not.toEqual(second.goal_id.uuid);
    // lightnav_msgs/Waypoint の全欄を、省略した欄は既定の値（通過・待たない・向きなし）で埋めて送る。
    const defaults = { profile: "", arrival_action: 0, wait_s: 0, align_heading: false, heading_rad: 0 };
    expect(first.goal).toEqual({ waypoints: points.map((point) => ({ ...point, ...defaults })), start_index: 0 });
  });
  test("到着時の行動の欄はそのまま goal に入る（行動・待つ秒数）", () => {
    const goal = createGoal([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 }, { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 3 }]);
    expect(goal.goal.waypoints.map((point) => [point.arrival_action, point.wait_s])).toEqual([[2, 5], [3, 0]]);
  });
  test("向き合わせ（止まる行動と組み合わせ）は goal に入り、heading_rad もそのまま送る", () => {
    const goal = createGoal([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 1.5 }, { x: 3, y: 4, arrival_radius_m: 0 }]);
    expect(goal.goal.waypoints.map((point) => [point.arrival_action, point.align_heading, point.heading_rad])).toEqual([[1, true, 1.5], [0, false, 0]]);
  });
  test("手動区間（MANUAL）は goal に入る（lightnav の PR #135 のあと）", () => {
    const goal = createGoal([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 4 }, { x: 3, y: 4, arrival_radius_m: 0 }]);
    expect(goal.goal.waypoints.map((point) => point.arrival_action)).toEqual([4, 0]);
  });
  test("lightnav が拒否する goal は、作らずに理由を出す（範囲外の待ち秒・通過と向き合わせ・profile）", () => {
    expect(() => createGoal([{ x: 0, y: 0, arrival_radius_m: 0, arrival_action: 2, wait_s: 601 }])).toThrow(/1 番目: wait_s/);
    expect(() => createGoal([{ x: 0, y: 0, arrival_radius_m: 0, align_heading: true, heading_rad: 1 }])).toThrow(/両立しません/);
    expect(() => createGoal([{ x: 0, y: 0, arrival_radius_m: 0, profile: "narrow" }])).toThrow(/profile/);
  });
  test("空と不正な値は拒否する", () => {
    expect(() => createGoal([])).toThrow();
    expect(() => createGoal([{ x: 0, y: 0, arrival_radius_m: -1 }])).toThrow();
    expect(() => createGoal([{ x: Infinity, y: 0, arrival_radius_m: 0 }])).toThrow();
  });
  test("走り始める点（start_index）を goal に入れる。既定は 0", () => {
    const points = [{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0 }, { x: 5, y: 6, arrival_radius_m: 0 }];
    expect(createGoal(points).goal.start_index).toBe(0);
    expect(createGoal(points, 2).goal.start_index).toBe(2);
    // 飛ばす点も goal には入れる（lightnav は全点を受け取り、start_index から走る）。
    expect(createGoal(points, 2).goal.waypoints).toHaveLength(3);
  });
  test.each([
    ["点の数と同じ", 3],
    ["負の数", -1],
    ["整数でない", 0.5],
  ])("start_index が範囲外（%s）なら作らない", (_name, startIndex) => {
    const points = [{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0 }, { x: 5, y: 6, arrival_radius_m: 0 }];
    expect(() => createGoal(points, startIndex)).toThrow(/走り始める点/);
  });
  test("飛ばす点に不正な値があっても断る（lightnav は全点を検査する）", () => {
    expect(() => createGoal([{ x: 0, y: 0, arrival_radius_m: 0, profile: "narrow" }, { x: 1, y: 0, arrival_radius_m: 0 }], 1)).toThrow(/1 番目: .*profile/);
  });
  test("書き込み接続がなければ全操作を拒否する", async () => {
    const client = new MissionClient(null);
    const goal = createGoal([{ x: 1, y: 2, arrival_radius_m: 0 }]);
    await expect(client.sendGoal(goal)).rejects.toThrow();
    await expect(client.getResult(goal.goal_id)).rejects.toThrow();
    await expect(client.cancel()).rejects.toThrow();
    await expect(client.trigger("pause")).rejects.toThrow();
    await expect(client.trigger("resume")).rejects.toThrow();
  });
});
