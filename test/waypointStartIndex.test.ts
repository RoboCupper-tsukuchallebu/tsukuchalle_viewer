import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waypointStore } from "../src/store/waypointStore.ts";

const point = (x: number) => ({ x, y: 0, arrival_radius_m: 0 });

beforeEach(() => {
  waypointStore.replaceAll([point(0), point(1), point(2), point(3)]);
});
afterEach(() => {
  waypointStore.replaceAll([]);
});

describe("走り始める点（start_index）", () => {
  it("既定は 0（最初の点から）", () => {
    expect(waypointStore.startIndex()).toBe(0);
  });

  it("範囲内の整数なら選べ、購読者に知らせる", () => {
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.setStartIndex(2);
    release();

    expect(waypointStore.startIndex()).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["負の数", -1],
    ["点の数と同じ", 4],
    ["整数でない", 1.5],
    ["NaN", Number.NaN],
  ])("%s は受け付けず、変えない", (_name, index) => {
    waypointStore.setStartIndex(1);

    waypointStore.setStartIndex(index);

    expect(waypointStore.startIndex()).toBe(1);
  });

  it("前の点を消すと、同じ点を指すように 1 つ前にずれる", () => {
    waypointStore.setStartIndex(2);

    waypointStore.remove(0);

    expect(waypointStore.startIndex()).toBe(1);
    expect(waypointStore.get()[waypointStore.startIndex()]?.x).toBe(2);
  });

  it("後ろの点を消しても変わらない", () => {
    waypointStore.setStartIndex(1);

    waypointStore.remove(3);

    expect(waypointStore.startIndex()).toBe(1);
  });

  it("走り始める点そのものを消すと、0（最初から）に戻る", () => {
    waypointStore.setStartIndex(2);

    waypointStore.remove(2);

    expect(waypointStore.startIndex()).toBe(0);
  });

  it("並べ替えでは、選んだ点についていく（動かした点・入れ替わった点のどちらでも）", () => {
    waypointStore.setStartIndex(1);
    waypointStore.move(1, 1);
    expect(waypointStore.startIndex()).toBe(2);
    expect(waypointStore.get()[2]?.x).toBe(1);

    waypointStore.move(1, 1);
    expect(waypointStore.startIndex()).toBe(1);
    expect(waypointStore.get()[1]?.x).toBe(1);
  });

  it("選んでいなければ、並べ替えても 0（新しい 1 番目から）のままで、選んでいないのまま（規則 A）", () => {
    waypointStore.move(0, 1);
    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.get()[0]?.x).toBe(1);
    expect(waypointStore.isStartChosen()).toBe(false);

    waypointStore.move(2, -2);
    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.isStartChosen()).toBe(false);
  });

  it("末尾に点を足しても変わらない", () => {
    waypointStore.setStartIndex(3);

    waypointStore.add(9, 9);

    expect(waypointStore.startIndex()).toBe(3);
  });

  it("位置・半径・行動を変えても変わらない", () => {
    waypointStore.setStartIndex(2);

    waypointStore.setPosition(2, 5, 5);
    waypointStore.radius(2, 1);
    waypointStore.setBehavior(2, { arrival_action: 1 });

    expect(waypointStore.startIndex()).toBe(2);
  });

  it("丸ごと置き換えると、指定が無ければ 0 に戻る", () => {
    waypointStore.setStartIndex(2);

    waypointStore.replaceAll([point(5), point(6), point(7)]);

    expect(waypointStore.startIndex()).toBe(0);
  });

  it("選んだかどうか（規則 A）: 既定は選んでいない。選ぶと選んだになり、1 番目を選び直しても選んだのまま", () => {
    expect(waypointStore.isStartChosen()).toBe(false);

    waypointStore.setStartIndex(2);
    expect(waypointStore.isStartChosen()).toBe(true);

    waypointStore.setStartIndex(0);
    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.isStartChosen()).toBe(true);
  });

  it("既定（選んでいない）のまま 1 番目を選ぶと、番号は同じでも選んだになり、購読者に知らせる", () => {
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.setStartIndex(0);
    waypointStore.setStartIndex(0);
    release();

    expect(waypointStore.isStartChosen()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("前の点を消す・並べ替えでは選んだのまま、選んだ点を消すと選んでいないに戻る", () => {
    waypointStore.setStartIndex(2);

    waypointStore.remove(0);
    waypointStore.move(0, 1);
    expect(waypointStore.isStartChosen()).toBe(true);

    waypointStore.remove(waypointStore.startIndex());
    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.isStartChosen()).toBe(false);
  });

  it("丸ごと置き換えると、指定が無ければ選んでいないに戻る。指定すれば選んだのまま。範囲外なら選んでいないに戻る", () => {
    waypointStore.setStartIndex(2);
    waypointStore.replaceAll([point(5), point(6)]);
    expect(waypointStore.isStartChosen()).toBe(false);

    waypointStore.replaceAll([point(5), point(6), point(7)], 2, true);
    expect(waypointStore.isStartChosen()).toBe(true);

    waypointStore.replaceAll([point(5)], 3, true);
    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.isStartChosen()).toBe(false);
  });

  it("置き換えのときに走り始める点を渡せる（範囲外なら 0）", () => {
    waypointStore.replaceAll([point(5), point(6), point(7)], 2);
    expect(waypointStore.startIndex()).toBe(2);

    waypointStore.replaceAll([point(5)], 3);
    expect(waypointStore.startIndex()).toBe(0);
  });

  it("clearStartChoice で「自動」（選んでいない・番号 0）に戻り、選んでいなければ何も知らせない", () => {
    waypointStore.setStartIndex(2);
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.clearStartChoice();
    waypointStore.clearStartChoice();
    release();

    expect(waypointStore.isStartChosen()).toBe(false);
    expect(waypointStore.startIndex()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("選んでいない状態から 1 番目（0）を選ぶと、選んだことになり知らせる", () => {
    const listener = vi.fn();
    const release = waypointStore.subscribe(listener);

    waypointStore.setStartIndex(0);
    release();

    expect(waypointStore.isStartChosen()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
