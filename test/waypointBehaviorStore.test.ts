import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeChangesFromSent } from "../src/panels/waypoints/sentChanges.ts";
import { waypointStore } from "../src/store/waypointStore.ts";

beforeEach(() => { waypointStore.replaceAll([]); });
afterEach(() => { waypointStore.replaceAll([]); });

describe("waypointStore.setBehavior", () => {
  it("その点の到着時の行動の欄だけを変える。位置・到達半径・ほかの点はそのまま", () => {
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0.5 }, { x: 3, y: 4, arrival_radius_m: 0 }]);

    waypointStore.setBehavior(0, { arrival_action: 2, wait_s: 5 });

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0.5, arrival_action: 2, wait_s: 5 }, { x: 3, y: 4, arrival_radius_m: 0 }]);
  });

  it("続けて変えても、前の欄を保つ", () => {
    waypointStore.add(1, 2);
    waypointStore.setBehavior(0, { arrival_action: 1 });
    waypointStore.setBehavior(0, { align_heading: true, heading_rad: 1.5 });

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 1.5 }]);
  });

  it("無い番号・有限でない数は受け付けない（一覧は変わらず、通知もしない）", () => {
    waypointStore.add(1, 2);
    let notified = 0;
    const release = waypointStore.subscribe(() => { notified += 1; });

    waypointStore.setBehavior(5, { arrival_action: 1 });
    waypointStore.setBehavior(0, { wait_s: Number.NaN });
    waypointStore.setBehavior(0, { heading_rad: Number.POSITIVE_INFINITY });
    release();

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }]);
    expect(notified).toBe(0);
  });

  it("並べ替えと削除でも、行動の欄は点についていく", () => {
    waypointStore.replaceAll([{ x: 1, y: 0, arrival_radius_m: 0, arrival_action: 2, wait_s: 3 }, { x: 2, y: 0, arrival_radius_m: 0 }, { x: 3, y: 0, arrival_radius_m: 0, arrival_action: 3 }]);

    waypointStore.move(0, 1);
    waypointStore.remove(0);

    expect(waypointStore.get()).toEqual([{ x: 1, y: 0, arrival_radius_m: 0, arrival_action: 2, wait_s: 3 }, { x: 3, y: 0, arrival_radius_m: 0, arrival_action: 3 }]);
  });
});

describe("describeChangesFromSent と行動の欄", () => {
  const plain = { x: 1, y: 2, arrival_radius_m: 0 };

  it("行動だけを変えた点も、変更として出す。既定の行動の点は今までの書き方のまま", () => {
    const lines = describeChangesFromSent([plain, plain], [plain, { ...plain, arrival_action: 2, wait_s: 5 }]);

    expect(lines).toEqual([
      "前回送った内容から変更: 1 件",
      "2 番目: (1.000, 2.000, 半径 0.00) → (1.000, 2.000, 半径 0.00、待つ 5 秒)",
    ]);
  });

  it("止まる・一時停止も書く", () => {
    expect(describeChangesFromSent([plain], [{ ...plain, arrival_action: 1 }])[1]).toContain("止まる");
    expect(describeChangesFromSent([plain], [{ ...plain, arrival_action: 3 }])[1]).toContain("一時停止");
  });

  it("既定の値を明示した点は、欄の無い点と同じ（変更なし）", () => {
    expect(describeChangesFromSent([plain], [{ ...plain, arrival_action: 0, wait_s: 0, align_heading: false }])).toEqual(["前回送った内容から変更: なし"]);
  });
});
