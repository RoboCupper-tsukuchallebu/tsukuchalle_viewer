import { afterEach, describe, expect, it, vi } from "vitest";
import type { Waypoint } from "../src/control/missionClient.ts";
import { canInsertAfter, findInsertionSegment, midpointOf, placeWaypointFromClick, segmentInsertionDistanceMeters } from "../src/panels/waypoints/waypointInsertion.ts";
import { behaviorOf } from "../src/control/waypointArrival.ts";
import { waypointStore } from "../src/store/waypointStore.ts";

afterEach(() => {
  waypointStore.replaceAll([]);
});

const straightLine = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

describe("midpointOf", () => {
  it("2 点の中点を返す", () => {
    expect(midpointOf({ x: 0, y: 0 }, { x: 4, y: -2 })).toEqual({ x: 2, y: -1 });
  });
});

describe("findInsertionSegment", () => {
  it("線分の近く（1.5 m 以内）のクリックは、その線分の番号を返す", () => {
    expect(findInsertionSegment(straightLine, { x: 5, y: 1.4 })).toBe(0);
    expect(findInsertionSegment(straightLine, { x: 9, y: 5 })).toBe(1);
  });

  it("ちょうど 1.5 m は近いとみなし、それより遠いと undefined", () => {
    expect(findInsertionSegment(straightLine, { x: 5, y: segmentInsertionDistanceMeters })).toBe(0);
    expect(findInsertionSegment(straightLine, { x: 5, y: segmentInsertionDistanceMeters + 0.01 })).toBeUndefined();
  });

  it("端点より外側（垂線の足が線分の外）は、近くても undefined（末尾へ伸ばす操作）", () => {
    expect(findInsertionSegment([{ x: 0, y: 0 }, { x: 10, y: 0 }], { x: 11, y: 0 })).toBeUndefined();
    expect(findInsertionSegment([{ x: 0, y: 0 }, { x: 10, y: 0 }], { x: -0.5, y: 0.5 })).toBeUndefined();
  });

  it("2 つの線分が近いときは、距離が小さい方を返す", () => {
    expect(findInsertionSegment(straightLine, { x: 9.9, y: 0.5 })).toBe(1);
    expect(findInsertionSegment(straightLine, { x: 9.5, y: 0.2 })).toBe(0);
  });

  it("点が 0 または 1 個なら undefined", () => {
    expect(findInsertionSegment([], { x: 0, y: 0 })).toBeUndefined();
    expect(findInsertionSegment([{ x: 0, y: 0 }], { x: 0, y: 0 })).toBeUndefined();
  });

  it("長さ 0 の線分と有限でない点の線分は数えない", () => {
    expect(findInsertionSegment([{ x: 1, y: 1 }, { x: 1, y: 1 }], { x: 1, y: 1.2 })).toBeUndefined();
    expect(findInsertionSegment([{ x: 0, y: 0 }, { x: Number.NaN, y: 0 }], { x: 0, y: 0 })).toBeUndefined();
    expect(findInsertionSegment([{ x: 0, y: 0 }, { x: Number.POSITIVE_INFINITY, y: 0 }], { x: 5, y: 0 })).toBeUndefined();
  });

  it("しきい値を渡せる", () => {
    expect(findInsertionSegment(straightLine, { x: 5, y: 3 }, 3)).toBe(0);
    expect(findInsertionSegment(straightLine, { x: 5, y: 3 }, 2)).toBeUndefined();
  });
});

describe("canInsertAfter", () => {
  const points: Waypoint[] = [{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0 }, { x: 2, y: 0, arrival_radius_m: 0 }];

  it("最後の点と範囲外は押せない", () => {
    expect(canInsertAfter(points, 0)).toBe(true);
    expect(canInsertAfter(points, 1)).toBe(true);
    expect(canInsertAfter(points, 2)).toBe(false);
    expect(canInsertAfter(points, 3)).toBe(false);
    expect(canInsertAfter(points, -1)).toBe(false);
    expect(canInsertAfter([], 0)).toBe(false);
  });
});

describe("waypointStore.insertAfter", () => {
  it("次の点との中点に 1 点入れ、到達半径は 0、到着時の行動は既定（通過）にする", () => {
    waypointStore.replaceAll([
      { x: 0, y: 0, arrival_radius_m: 0.5, arrival_action: 1 },
      { x: 4, y: 2, arrival_radius_m: 0.5 },
      { x: 8, y: 2, arrival_radius_m: 0.5 },
    ]);

    waypointStore.insertAfter(0);

    const points = waypointStore.get();
    expect(points.map((point) => [point.x, point.y])).toEqual([[0, 0], [2, 1], [4, 2], [8, 2]]);
    expect(points[1]).toEqual({ x: 2, y: 1, arrival_radius_m: 0 });
    expect(behaviorOf(points[1] as Waypoint).arrival_action).toBe(0);
    expect(points[0]?.arrival_action).toBe(1);
  });

  it("最後の点と範囲外では何も変えず、通知もしない", () => {
    waypointStore.add(0, 0);
    waypointStore.add(2, 0);
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.insertAfter(1);
    waypointStore.insertAfter(5);
    waypointStore.insertAfter(-1);
    release();

    expect(waypointStore.get()).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it("元の配列は書き換えない", () => {
    waypointStore.add(0, 0);
    waypointStore.add(2, 0);
    const before = waypointStore.get();

    waypointStore.insertAfter(0);

    expect(before).toHaveLength(2);
    expect(waypointStore.get()).toHaveLength(3);
  });
});

describe("waypointStore.insertAt と走り始める点", () => {
  const four = [0, 1, 2, 3].map((x) => ({ x, y: 0, arrival_radius_m: 0 }));

  it("人が選んだ走り始める点より前に入れたら、同じ点を指すよう番号を 1 つずらす", () => {
    waypointStore.replaceAll(four, 2, true);

    waypointStore.insertAt(1, 0.5, 0);

    expect(waypointStore.startIndex()).toBe(3);
    expect(waypointStore.get()[waypointStore.startIndex()]?.x).toBe(2);
    expect(waypointStore.isStartChosen()).toBe(true);
  });

  it("選んだ点の位置に入れたときも、選んだ点は後ろへ動く（同じ点を指す）", () => {
    waypointStore.replaceAll(four, 2, true);

    waypointStore.insertAt(2, 1.5, 0);

    expect(waypointStore.get()[waypointStore.startIndex()]?.x).toBe(2);
  });

  it("選んだ点より後ろに入れたら番号はそのまま", () => {
    waypointStore.replaceAll(four, 1, true);

    waypointStore.insertAt(3, 2.5, 0);

    expect(waypointStore.startIndex()).toBe(1);
  });

  it("選んでいなければ 0 のまま（送るときに自動で決める）", () => {
    waypointStore.replaceAll(four);

    waypointStore.insertAt(1, 0.5, 0);

    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.isStartChosen()).toBe(false);
  });

  it.each([
    ["番号が負", -1, 1, 1],
    ["番号が点の数を超える", 5, 1, 1],
    ["番号が整数でない", 0.5, 1, 1],
    ["x が NaN", 1, Number.NaN, 1],
    ["y が無限大", 1, 1, Number.POSITIVE_INFINITY],
  ])("%s なら何も変えない", (_name, index, x, y) => {
    waypointStore.replaceAll(four);

    waypointStore.insertAt(index, x, y);

    expect(waypointStore.get()).toHaveLength(4);
  });

  it("点の数と同じ番号は末尾に足す", () => {
    waypointStore.replaceAll(four);

    waypointStore.insertAt(4, 9, 9);

    expect(waypointStore.get().at(-1)).toEqual({ x: 9, y: 9, arrival_radius_m: 0 });
  });
});

describe("placeWaypointFromClick", () => {
  it("線分の近くのクリックは、その線分の間に差し込む（末尾には足さない）", () => {
    waypointStore.replaceAll(straightLine.map((point) => ({ ...point, arrival_radius_m: 0 })));

    placeWaypointFromClick({ x: 4, y: 1 });

    expect(waypointStore.get().map((point) => [point.x, point.y])).toEqual([[0, 0], [4, 1], [10, 0], [10, 10]]);
  });

  it("どの線分からも遠いクリックは、末尾に足す", () => {
    waypointStore.replaceAll(straightLine.map((point) => ({ ...point, arrival_radius_m: 0 })));

    placeWaypointFromClick({ x: 4, y: 5 });

    expect(waypointStore.get().map((point) => [point.x, point.y])).toEqual([[0, 0], [10, 0], [10, 10], [4, 5]]);
  });

  it("点が 1 つ以下なら末尾に足す", () => {
    placeWaypointFromClick({ x: 1, y: 1 });
    placeWaypointFromClick({ x: 2, y: 2 });

    expect(waypointStore.get().map((point) => [point.x, point.y])).toEqual([[1, 1], [2, 2]]);
  });
});
