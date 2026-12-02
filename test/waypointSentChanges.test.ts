import { describe, expect, it } from "vitest";
import { describeChangesFromSent } from "../src/panels/waypoints/sentChanges.ts";

const point = (x: number, y: number, arrival_radius_m = 0) => ({ x, y, arrival_radius_m });

describe("describeChangesFromSent", () => {
  it("一度も送っていないときは、そう表示する", () => {
    expect(describeChangesFromSent(undefined, [point(1, 2)])).toEqual(["前回送った内容: なし（このページを開いてから、まだ mission に送っていません）"]);
  });

  it("変わっていなければ、変更なしと表示する", () => {
    expect(describeChangesFromSent([point(1, 2)], [point(1, 2)])).toEqual(["前回送った内容から変更: なし"]);
  });

  it("動いた点を、番号と変更前→変更後で出す。動いていない点は出さない", () => {
    const lines = describeChangesFromSent([point(1, 2), point(3, 4)], [point(1, 2), point(3.5, 4.25, 0.5)]);
    expect(lines).toEqual([
      "前回送った内容から変更: 1 件",
      "2 番目: (3.000, 4.000, 半径 0.00) → (3.500, 4.250, 半径 0.50)",
    ]);
  });

  it("追加と削除も番号つきで出す", () => {
    expect(describeChangesFromSent([point(1, 2), point(3, 4)], [point(1, 2), point(3, 4), point(5, 6)])).toContain("3 番目: 追加 (5.000, 6.000, 半径 0.00)");
    expect(describeChangesFromSent([point(1, 2), point(3, 4)], [point(1, 2)])).toContain("2 番目: 削除（変更前 (3.000, 4.000, 半径 0.00)）");
  });

  it("変更が多いときは先頭の数件だけ出し、残りは件数にする", () => {
    const sent = Array.from({ length: 12 }, (_, index) => point(index, 0));
    const current = sent.map((item) => point(item.x, 1));
    const lines = describeChangesFromSent(sent, current);
    expect(lines[0]).toBe("前回送った内容から変更: 12 件");
    expect(lines).toHaveLength(1 + 8 + 1);
    expect(lines.at(-1)).toBe("ほか 4 件");
  });
});
