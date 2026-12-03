import { describe, expect, test } from "vitest";
import { describeSavedMap, describeUseMapAvailability, parseSavedMapList, parseUseMapResponse } from "../src/panels/services/savedMaps.ts";

const entry = { name: "course", modified_at: "2026-12-03T06:30:00Z", is_replaced: false, has_map_pcd: true, has_map_yaml: true };

describe("parseSavedMapList", () => {
  test("service-manager の一覧を読む", () => {
    expect(parseSavedMapList({ maps: [entry] })).toEqual([{ name: "course", modifiedAt: "2026-12-03T06:30:00Z", isReplaced: false, hasMapPcd: true, hasMapYaml: true }]);
    expect(parseSavedMapList({ maps: [] })).toEqual([]);
  });

  test("形が違う本文は null（services の配列が返ったときなど）", () => {
    for (const value of [null, [], [entry], {}, { maps: "x" }, { maps: [{ ...entry, name: 3 }] }, { maps: [{ ...entry, has_map_pcd: "yes" }] }]) {
      expect(parseSavedMapList(value)).toBeNull();
    }
  });

  test("lightnav が断る名前は一覧に載せない", () => {
    expect(parseSavedMapList({ maps: [entry, { ...entry, name: "../x" }, { ...entry, name: ".saving-x" }] })?.map((map) => map.name)).toEqual(["course"]);
  });
});

describe("describeSavedMap", () => {
  test("名前と更新時刻、退避した地図と欠けたファイルを書く", () => {
    const map = { name: "map-20261203-1600-replaced", modifiedAt: "2026-12-03T07:00:00Z", isReplaced: true, hasMapPcd: false, hasMapYaml: false };
    const text = describeSavedMap(map);
    expect(text).toContain("map-20261203-1600-replaced");
    expect(text).toContain("退避した地図");
    expect(text).toContain("map.pcd がありません");
    expect(text).toContain("2026-12-03T07:00:00Z");
    expect(describeSavedMap({ ...map, isReplaced: false, hasMapPcd: true, hasMapYaml: true })).not.toMatch(/退避|ありません/);
  });
});

describe("describeUseMapAvailability", () => {
  test("自己位置推定（localization モード）で動いているときだけ使える", () => {
    expect(describeUseMapAvailability({ running: true, mode: "localization" })).toBeNull();
    expect(describeUseMapAvailability({ running: true, mode: "mapping" })).toContain("地図作成中");
    expect(describeUseMapAvailability({ running: false, mode: null })).toContain("止まっています");
    expect(describeUseMapAvailability({ running: true, mode: null })).toContain("モードが分かりません");
    expect(describeUseMapAvailability(undefined)).toContain("状態を取得");
  });
});

describe("parseUseMapResponse", () => {
  test("成功の本文と失敗の本文を読む", () => {
    expect(parseUseMapResponse({ ok: true, message: "using", replaced_directory: "/data/maps/x-replaced" })).toEqual({ message: "using", replacedDirectory: "/data/maps/x-replaced" });
    expect(parseUseMapResponse({ ok: true, message: "using", replaced_directory: "" })).toEqual({ message: "using", replacedDirectory: null });
    expect(parseUseMapResponse({ error: "boom" })).toBeNull();
    expect(parseUseMapResponse(null)).toBeNull();
  });
});
