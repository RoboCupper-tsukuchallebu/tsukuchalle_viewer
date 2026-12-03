import { describe, expect, test } from "vitest";
import {
  describeInvalidSavedMapName, describeSaveMapDestination, describeSaveMapOutcome, describeSaveMapProgress, describeSaveMapRow, findSaveMapStatus,
  isDefaultSaveMapOptions, parseSaveMapStatus,
} from "../src/panels/services/saveMap.ts";

describe("parseSaveMapStatus", () => {
  test("service-manager の値を読む", () => {
    expect(parseSaveMapStatus({ state: "succeeded", message: "saved; loop closures: 2", loop_closures: "2", elapsed_seconds: 12 }))
      .toEqual({ state: "succeeded", message: "saved; loop closures: 2", loopClosures: "2", timedOut: false, elapsedSeconds: 12, savedDirectory: null });
    expect(parseSaveMapStatus({ state: "idle", message: null, loop_closures: null, elapsed_seconds: null }))
      .toEqual({ state: "idle", message: null, loopClosures: null, timedOut: false, elapsedSeconds: null, savedDirectory: null });
  });

  test("形が違うものは null にする", () => {
    for (const value of [undefined, null, "running", 3, [], {}, { state: "unknown" }, { state: 1 }]) {
      expect(parseSaveMapStatus(value)).toBeNull();
    }
  });

  test("時間切れは timed_out が true のときだけ", () => {
    expect(parseSaveMapStatus({ state: "failed", timed_out: true })?.timedOut).toBe(true);
    for (const value of [false, "true", 1, null, undefined]) {
      expect(parseSaveMapStatus({ state: "failed", timed_out: value })?.timedOut).toBe(false);
    }
  });

  test("型の違う項目は null にして、状態は残す", () => {
    expect(parseSaveMapStatus({ state: "running", message: 1, loop_closures: 4, elapsed_seconds: "3" }))
      .toEqual({ state: "running", message: null, loopClosures: null, timedOut: false, elapsedSeconds: null, savedDirectory: null });
    expect(parseSaveMapStatus({ state: "running", elapsed_seconds: Number.NaN })?.elapsedSeconds).toBeNull();
  });
});

describe("findSaveMapStatus", () => {
  test("localization の項目だけを読む", () => {
    const services = [{ id: "drive", save_map: { state: "running" } }, { id: "localization", save_map: { state: "failed", message: "x" } }, null];
    expect(findSaveMapStatus(services, "localization")?.state).toBe("failed");
  });

  test("配列でない・localization が無い・save_map が無いときは null", () => {
    expect(findSaveMapStatus({}, "localization")).toBeNull();
    expect(findSaveMapStatus([{ id: "drive" }], "localization")).toBeNull();
    expect(findSaveMapStatus([{ id: "localization" }], "localization")).toBeNull();
  });
});

describe("表示の文", () => {
  const base = { message: null, loopClosures: null, timedOut: false, elapsedSeconds: null, savedDirectory: null };

  test("進行は経過の秒を出す（無ければ出さない）", () => {
    expect(describeSaveMapProgress({ ...base, state: "running", elapsedSeconds: 42 })).toContain("経過 42 秒");
    expect(describeSaveMapProgress({ ...base, state: "running" })).not.toContain("経過");
  });

  test("成功は応答をそのまま出し、ループを閉じなかったときだけ注意を足す", () => {
    expect(describeSaveMapOutcome({ ...base, state: "succeeded", message: "saved; loop closures: 4", loopClosures: "4" })).toBe("地図を保存しました: saved; loop closures: 4");
    expect(describeSaveMapOutcome({ ...base, state: "succeeded", message: "saved; loop closures: off", loopClosures: "off" })).toContain("ループ閉じ込みは行われませんでした");
  });

  test("失敗は理由を出す。理由が無ければ不明と出す", () => {
    expect(describeSaveMapOutcome({ ...base, state: "failed", message: "boom" })).toBe("地図の保存に失敗しました: boom");
    expect(describeSaveMapOutcome({ ...base, state: "failed" })).toContain("理由は不明");
  });

  test("行の表示は idle と無しでは出さない", () => {
    expect(describeSaveMapRow(null)).toBeNull();
    expect(describeSaveMapRow({ ...base, state: "idle" })).toBeNull();
    expect(describeSaveMapRow({ ...base, state: "running" })).toContain("保存しています");
    expect(describeSaveMapRow({ ...base, state: "failed", message: "boom" })).toContain("boom");
  });
});

describe("保存先（lightweight-nav-stack#134）", () => {
  test("saved_directory を読む（文字列でなければ null）", () => {
    expect(parseSaveMapStatus({ state: "succeeded", saved_directory: "/data/maps/course" })?.savedDirectory).toBe("/data/maps/course");
    for (const value of [undefined, null, 3, ""]) expect(parseSaveMapStatus({ state: "succeeded", saved_directory: value })?.savedDirectory).toBeNull();
  });

  test("成功の文に保存先を添える", () => {
    const base = { message: "saved", loopClosures: "2", timedOut: false, elapsedSeconds: 3, savedDirectory: "/data/maps/course" };
    expect(describeSaveMapOutcome({ ...base, state: "succeeded" })).toContain("保存先: /data/maps/course");
    expect(describeSaveMapOutcome({ ...base, state: "failed", message: "could not replace" })).toContain("書けた地図: /data/maps/course");
  });

  test("名前は lightnav と同じ規則（英数字・-・_、1〜64 文字）。空は日時の名前なので通す", () => {
    for (const name of ["", "course_A-1", "1".repeat(64), "123"]) expect(describeInvalidSavedMapName(name)).toBeNull();
    for (const name of ["a b", "../map", ".hidden", "地図", "a/b", "x".repeat(65), "a'b", "course\n"]) expect(describeInvalidSavedMapName(name)).not.toBeNull();
  });

  test("保存先の説明", () => {
    expect(describeSaveMapDestination({ name: "course", overwrite: false })).toContain("data/maps/course/");
    expect(describeSaveMapDestination({ name: "", overwrite: false })).toContain("data/maps/map-");
    const overwrite = describeSaveMapDestination({ name: "", overwrite: true });
    expect(overwrite).toContain("data/map を上書き");
    expect(overwrite).toContain("-replaced");
  });

  test("既定（名前なし・上書きしない）かどうか", () => {
    expect(isDefaultSaveMapOptions({ name: "", overwrite: false })).toBe(true);
    expect(isDefaultSaveMapOptions({ name: "a", overwrite: false })).toBe(false);
    expect(isDefaultSaveMapOptions({ name: "", overwrite: true })).toBe(false);
  });
});
