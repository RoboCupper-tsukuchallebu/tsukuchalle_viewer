import { afterEach, describe, expect, it, vi } from "vitest";
import { waypointStore } from "../src/store/waypointStore.ts";

afterEach(() => {
  while (waypointStore.get().length > 0) waypointStore.remove(0);
});

describe("waypointStore.setPosition", () => {
  it("指定した点の x, y だけを変え、到達半径と順序と他の点は変えない", () => {
    waypointStore.add(1, 2);
    waypointStore.add(3, 4);
    waypointStore.radius(0, 0.5);

    waypointStore.setPosition(0, 9, 8);

    expect(waypointStore.get()).toEqual([{ x: 9, y: 8, arrival_radius_m: 0.5 }, { x: 3, y: 4, arrival_radius_m: 0 }]);
  });

  it("変更を購読者に通知し、元の配列は書き換えない", () => {
    waypointStore.add(1, 2);
    const before = waypointStore.get();
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.setPosition(0, 5, 6);
    release();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(before).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }]);
  });

  it.each([
    ["範囲外の番号", -1, 1, 1],
    ["範囲外の番号（大きい）", 5, 1, 1],
    ["x が NaN", 0, Number.NaN, 1],
    ["y が無限大", 0, 1, Number.POSITIVE_INFINITY],
    ["同じ位置", 0, 1, 2],
  ])("%s なら何も変えず、通知もしない", (_name, index, x, y) => {
    waypointStore.add(1, 2);
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.setPosition(index, x, y);
    release();

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }]);
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("waypointStore.replaceAll", () => {
  it("一覧を渡した点（順番どおり）で置き換え、購読者に 1 回通知する", () => {
    waypointStore.add(1, 2);
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.replaceAll([{ x: 5, y: 6, arrival_radius_m: 0 }, { x: 7, y: 8, arrival_radius_m: 0 }]);
    release();

    expect(waypointStore.get()).toEqual([{ x: 5, y: 6, arrival_radius_m: 0 }, { x: 7, y: 8, arrival_radius_m: 0 }]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("渡した配列と点を後から書き換えても、一覧は変わらない（不変更新）", () => {
    const source = [{ x: 1, y: 2, arrival_radius_m: 0 }];
    const before = waypointStore.get();

    waypointStore.replaceAll(source);
    source[0] = { x: 9, y: 9, arrival_radius_m: 9 };

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }]);
    expect(before).toEqual([]);
  });
});
