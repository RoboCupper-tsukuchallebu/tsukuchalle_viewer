import { describe, expect, it } from "vitest";
import { arrivalAction } from "../src/control/waypointArrival.ts";
import { describeImportConfirmation, largeSeamGapMeters, planImport } from "../src/panels/waypoints/waypointMerge.ts";

const current = [{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0.5, arrival_action: arrivalAction.wait, wait_s: 3 }];
const incoming = [{ x: 4, y: 4, arrival_radius_m: 0 }, { x: 5, y: 4, arrival_radius_m: 0, arrival_action: arrivalAction.stop }];
const notChosen = { index: 0, isChosen: false };
const chosen = (index: number) => ({ index, isChosen: true });

describe("planImport", () => {
  it("置き換え: 取り込んだ点だけになり、走り始める点は 0。つなぎ目は無い", () => {
    const plan = planImport(current, chosen(1), incoming, "replace");

    expect(plan.points).toEqual(incoming);
    expect(plan.startIndex).toBe(0);
    expect(plan.seam).toBeUndefined();
  });

  it("後ろに足す: 今の点の後ろに順番どおり並び、行動はそのまま。走り始める点は同じ点のまま。つなぎ目は今の最後と取り込んだ最初", () => {
    const plan = planImport(current, chosen(1), incoming, "append");

    expect(plan.points).toEqual([...current, ...incoming]);
    expect(plan.startIndex).toBe(1);
    expect(plan.seam).toEqual({ beforeNumber: 2, afterNumber: 3, gapMeters: 5 });
  });

  it("前に足す（走り始める点を選んでいた）: 取り込んだ点が先頭に並ぶ。走り始める点は、同じ点を指すようにずれる（規則 A）。つなぎ目は取り込んだ最後と今の最初", () => {
    const plan = planImport(current, chosen(1), incoming, "prepend");

    expect(plan.points).toEqual([...incoming, ...current]);
    expect(plan.startIndex).toBe(3);
    expect(plan.isStartChosen).toBe(true);
    expect(plan.seam?.beforeNumber).toBe(2);
    expect(plan.seam?.afterNumber).toBe(3);
    expect(plan.seam?.gapMeters).toBeCloseTo(Math.hypot(5, 4));
  });

  it("前に足す（走り始める点を選んでいない）: 走り始める点は 0（前に足した点から）のまま、選んでいないまま（規則 A）", () => {
    const plan = planImport(current, notChosen, incoming, "prepend");

    expect(plan.points).toEqual([...incoming, ...current]);
    expect(plan.startIndex).toBe(0);
    expect(plan.isStartChosen).toBe(false);
  });

  it("前に足す（1 番目を選び直していた）: 選んだ点と同じ点（今の 1 番目）を指すようにずれる（規則 A）", () => {
    const plan = planImport(current, chosen(0), incoming, "prepend");

    expect(plan.startIndex).toBe(incoming.length);
    expect(plan.isStartChosen).toBe(true);
  });

  it("後ろに足す: 選んだかどうかはそのまま。置き換え: 選んでいないに戻る", () => {
    expect(planImport(current, chosen(1), incoming, "append").isStartChosen).toBe(true);
    expect(planImport(current, notChosen, incoming, "append").isStartChosen).toBe(false);
    expect(planImport(current, chosen(1), incoming, "replace").isStartChosen).toBe(false);
  });

  it.each(["append", "prepend"] as const)("一覧が空なら、%s でも置き換えと同じ（つなぎ目なし）", (mode) => {
    const plan = planImport([], notChosen, incoming, mode);

    expect(plan.points).toEqual(incoming);
    expect(plan.seam).toBeUndefined();
  });

  it("渡した配列・点を書き換えない", () => {
    const before = JSON.stringify([current, incoming]);

    planImport(current, notChosen, incoming, "prepend");

    expect(JSON.stringify([current, incoming])).toBe(before);
  });

  it("足したあとに途中の点になる「通過」の最後の点（lightnav では止まるだったもの）を知らせる", () => {
    const passingLast = [{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0 }];

    expect(planImport(passingLast, notChosen, incoming, "append").demotedFinalNumber).toBe(2);
    expect(planImport(incoming, notChosen, passingLast, "prepend").demotedFinalNumber).toBe(2);
    expect(planImport(current, notChosen, incoming, "append").demotedFinalNumber).toBeUndefined();
    expect(planImport(passingLast, notChosen, incoming, "replace").demotedFinalNumber).toBeUndefined();
  });
});

describe("describeImportConfirmation", () => {
  const text = (request: ReturnType<typeof describeImportConfirmation>) => [...request.lines, ...(request.warnings ?? [])].join("\n");

  it("置き換え: 今までの文（追記ではありません）と、置き換えるのボタン", () => {
    const request = describeImportConfirmation({ title: "t", sourcePhrase: "route.yaml の", current, currentStart: notChosen, incomingCount: 2, mode: "replace", plan: planImport(current, notChosen, incoming, "replace") });

    expect(text(request)).toContain("今の一覧の 2 点を、route.yaml の 2 点で置き換えます（追記ではありません）。");
    expect(request.confirmLabel).toBe("置き換える");
  });

  it("後ろに足す: 合計・足した点の番号・つなぎ目の距離を出す。近ければ注意しない", () => {
    const near = [{ x: 1.5, y: 0, arrival_radius_m: 0 }];
    const request = describeImportConfirmation({ title: "t", sourcePhrase: "route.yaml の", current, currentStart: notChosen, incomingCount: 1, mode: "append", plan: planImport(current, notChosen, near, "append") });

    expect(text(request)).toContain("後ろに");
    expect(text(request)).toContain("合わせて 3 点");
    expect(text(request)).toContain("3〜3 番目");
    expect(text(request)).toContain("2 番目と 3 番目の距離: 0.50 m");
    expect(request.warnings ?? []).toHaveLength(0);
    expect(request.confirmLabel).toBe("後ろに足す");
  });

  it(`つなぎ目が ${String(largeSeamGapMeters)} m より遠いと注意を出す`, () => {
    const far = [{ x: 100, y: 0, arrival_radius_m: 0 }];
    const request = describeImportConfirmation({ title: "t", sourcePhrase: "ゲームパッドの", current, currentStart: notChosen, incomingCount: 1, mode: "prepend", plan: planImport(current, notChosen, far, "prepend") });

    expect(request.warnings?.join("\n")).toMatch(/つなぎ目.*100\.00 m/);
    expect(text(request)).toContain("前に");
    expect(text(request)).toContain("今の点は 2〜3 番目");
    expect(request.confirmLabel).toBe("前に足す");
  });

  it("走り始める点の変わり方を出す（前に足すとずれる・置き換えると自動に戻る）", () => {
    const prepend = describeImportConfirmation({ title: "t", sourcePhrase: "x の", current, currentStart: chosen(1), incomingCount: 2, mode: "prepend", plan: planImport(current, chosen(1), incoming, "prepend") });
    const replace = describeImportConfirmation({ title: "t", sourcePhrase: "x の", current, currentStart: chosen(1), incomingCount: 2, mode: "replace", plan: planImport(current, chosen(1), incoming, "replace") });

    expect(text(prepend)).toContain("走り始める点: 2 番目 → 4 番目（選んだ点と同じ点）");
    expect(text(replace)).toContain("走り始める点: 2 番目 → 自動（送るときに、ロボットの位置から通過した点を飛ばして決めます）");
  });

  it("走り始める点を選んでいないまま前に足すと、送るときに自動で決めることを出す（規則 A・決定 4）", () => {
    const request = describeImportConfirmation({ title: "t", sourcePhrase: "x の", current, currentStart: notChosen, incomingCount: 2, mode: "prepend", plan: planImport(current, notChosen, incoming, "prepend") });

    expect(text(request)).toContain("走り始める点: 自動（選んでいないので、送るときに、ロボットの位置から通過した点を飛ばして決めます）");
  });

  it("途中の点になる最後の「通過」の点を注意として出す", () => {
    const passingLast = [{ x: 0, y: 0, arrival_radius_m: 0 }];
    const request = describeImportConfirmation({ title: "t", sourcePhrase: "x の", current: passingLast, currentStart: notChosen, incomingCount: 2, mode: "append", plan: planImport(passingLast, notChosen, incoming, "append") });

    expect(request.warnings?.join("\n")).toMatch(/1 番目.*通過/);
  });
});
