import { describe, expect, it } from "vitest";
import {
  arrivalAction, behaviorOf, describeFinalPassNotice, findGoalProblem, findUnsupportedFeature, findWaypointProblem, isDefaultBehavior, maximumWaitSeconds,
} from "../src/control/waypointArrival.ts";

const plain = { x: 1, y: 2, arrival_radius_m: 0 };

describe("behaviorOf", () => {
  it("欄が無い点は、従来の動き（通過・待たない・向きなし）", () => {
    expect(behaviorOf(plain)).toEqual({ profile: "", arrival_action: 0, wait_s: 0, align_heading: false, heading_rad: 0 });
    expect(isDefaultBehavior(plain)).toBe(true);
  });

  it("既定以外の欄があれば既定の動きではない", () => {
    expect(isDefaultBehavior({ ...plain, arrival_action: arrivalAction.stop })).toBe(false);
    expect(isDefaultBehavior({ ...plain, arrival_action: arrivalAction.pass, wait_s: 0, align_heading: false, heading_rad: 0, profile: "" })).toBe(true);
    // 向き合わせなしのときの向きは使われないので、値が残っていても既定の動きとみなす（lightnav が書き出さないのと同じ）
    expect(isDefaultBehavior({ ...plain, heading_rad: 1 })).toBe(true);
  });
});

describe("findWaypointProblem（lightnav の find_waypoint_problem と同じ検査）", () => {
  it("既定の点と、4 つの行動（MANUAL を除く）の点は問題なし", () => {
    expect(findWaypointProblem(plain)).toBeUndefined();
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.stop })).toBeUndefined();
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.wait, wait_s: 5 })).toBeUndefined();
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.pause })).toBeUndefined();
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.stop, align_heading: true, heading_rad: 1.5 })).toBeUndefined();
  });

  it("未知の行動は断る", () => {
    expect(findWaypointProblem({ ...plain, arrival_action: 5 })).toMatch(/未知/);
    expect(findWaypointProblem({ ...plain, arrival_action: -1 })).toMatch(/未知/);
    expect(findWaypointProblem({ ...plain, arrival_action: 1.5 })).toMatch(/未知/);
  });

  it("待つ秒数は 0 以上 600 以下の有限値（境界を含む）", () => {
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.wait, wait_s: 0 })).toBeUndefined();
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.wait, wait_s: maximumWaitSeconds })).toBeUndefined();
    for (const waitSeconds of [-0.1, maximumWaitSeconds + 0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.wait, wait_s: waitSeconds }), String(waitSeconds)).toMatch(/wait_s/);
    }
  });

  it("通過と向き合わせは、最後の点でも両立しない", () => {
    expect(findWaypointProblem({ ...plain, align_heading: true, heading_rad: 0 })).toMatch(/PASS|通過/);
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.pass, align_heading: true, heading_rad: 0 })).toMatch(/align_heading/);
  });

  it("向き合わせのとき、向きは有限でなければならない", () => {
    expect(findWaypointProblem({ ...plain, arrival_action: arrivalAction.stop, align_heading: true, heading_rad: Number.NaN })).toMatch(/heading_rad/);
  });

  it("位置と到達半径も検査する", () => {
    expect(findWaypointProblem({ ...plain, x: Number.NaN })).toMatch(/x と y/);
    expect(findWaypointProblem({ ...plain, arrival_radius_m: -1 })).toMatch(/arrival_radius_m/);
  });
});

describe("findUnsupportedFeature（lightnav の find_unsupported_feature と同じ）", () => {
  it("向き合わせ・profile・MANUAL は、lightnav がまだ受け付けないので断る", () => {
    expect(findUnsupportedFeature({ ...plain, arrival_action: arrivalAction.stop, align_heading: true, heading_rad: 1 })).toMatch(/align_heading は未対応/);
    expect(findUnsupportedFeature({ ...plain, profile: "narrow" })).toMatch(/profile/);
    expect(findUnsupportedFeature({ ...plain, arrival_action: arrivalAction.manual })).toMatch(/MANUAL/);
  });

  it("通過・止まる・待つ・一時停止は受け付ける", () => {
    for (const action of [arrivalAction.pass, arrivalAction.stop, arrivalAction.wait, arrivalAction.pause]) {
      expect(findUnsupportedFeature({ ...plain, arrival_action: action })).toBeUndefined();
    }
  });
});

describe("findGoalProblem", () => {
  it("何番目の点かを添える（1 始まり）", () => {
    const problem = findGoalProblem([plain, { ...plain, arrival_action: arrivalAction.wait, wait_s: 601 }]);
    expect(problem).toMatch(/^2 番目: .*wait_s/);
  });

  it("問題の無い一覧は undefined、0 点は問題", () => {
    expect(findGoalProblem([plain, plain])).toBeUndefined();
    expect(findGoalProblem([])).toMatch(/1 点以上/);
  });

  it("向き合わせの点があれば、未対応の理由を出す", () => {
    expect(findGoalProblem([{ ...plain, arrival_action: arrivalAction.stop, align_heading: true, heading_rad: 0 }, plain])).toMatch(/^1 番目: align_heading は未対応/);
  });
});

describe("describeFinalPassNotice", () => {
  it("最後の点が通過なら、止まるに読み替わると伝える", () => {
    expect(describeFinalPassNotice([plain, plain])).toMatch(/最後の点.*通過.*止まる/);
  });

  it("最後の点が通過以外、または点が無いときは出さない", () => {
    expect(describeFinalPassNotice([plain, { ...plain, arrival_action: arrivalAction.stop }])).toBeUndefined();
    expect(describeFinalPassNotice([])).toBeUndefined();
  });
});
