import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { tuningItems, validateTuningInput, type TuningItem } from "../src/control/lightnavTuning.ts";
import {
  buildNavConfigChangeRequest,
  buildNavConfigSaveBody,
  navConfigChangeLine,
  navConfigFileValueText,
  navConfigSaveBlockedReason,
  missionRestartBlockedReason,
  navConfigWarnings,
  navRestartBlockedReason,
  parseNavConfigSaveResult,
  parseNavConfigSnapshot,
  restartConfirmationWarnings,
  savableItems,
  type NavConfigSnapshot,
} from "../src/control/navConfig.ts";

const sha256 = "a".repeat(64);

function snapshotOf(values: Record<string, number>, overrides: Partial<NavConfigSnapshot> = {}): NavConfigSnapshot {
  const sources = new Map(Object.keys(values).map((name): [string, "robot.yaml"] => [name, "robot.yaml"]));
  return { sha256, values: new Map(Object.entries(values)), sources, unreadableNames: new Set(), isWritable: true, ...overrides };
}

const nameOf = (shortName: string): string => {
  const found = tuningItems.find((item) => item.shortName === shortName);
  if (found === undefined) {
    throw new Error(`項目が無い: ${shortName}`);
  }
  return found.parameterName;
};
const textsOf = (entries: Record<string, string>): Map<string, string> => new Map(Object.entries(entries).map(([shortName, text]) => [nameOf(shortName), text]));
const itemOf = (shortName: string): TuningItem => {
  const found = savableItems.find((item) => item.shortName === shortName);
  if (found === undefined) {
    throw new Error(`保存できる項目が無い: ${shortName}`);
  }
  return found;
};

describe("service-manager の許可リストとの一致", () => {
  type AllowedItem = { node: string; name: string; type: string; minimum: number; maximum: number; zero_allowed: boolean; decimals: number };
  const allowed = JSON.parse(readFileSync(new URL("../service-manager/nav_config_items.json", import.meta.url), "utf8")) as AllowedItem[];

  test("保存できる項目の名前・型・範囲・桁数が、許可リストと同じ（順序は問わない）", () => {
    const fromScreen = savableItems.map((item) => ({
      node: item.node, name: item.shortName, type: item.valueType === "integer" ? "integer" : "float",
      minimum: item.minimum, maximum: item.maximum, zero_allowed: item.isZeroAllowed, decimals: item.fractionDigits,
    }));
    const sortByKey = (entries: { node: string; name: string }[]) => [...entries].sort((a, b) => `${a.node}.${a.name}`.localeCompare(`${b.node}.${b.name}`));
    expect(sortByKey(fromScreen)).toEqual(sortByKey(allowed));
  });

  test("表示だけの項目と safety_gate の ceiling は、保存できる項目に入らない", () => {
    const names = savableItems.map((item) => item.shortName);
    expect(names).not.toContain("local_plan_enabled");
    expect(names).not.toContain("memory_max_range_m");
    expect(names).not.toContain("v_max_ceiling");
  });
});

describe("設定ファイルの読み取り", () => {
  test("効いている値・出どころ・ハッシュ・書き込めるかを取り込む。どちらのファイルにも無い項目（null）は入らない", () => {
    const snapshot = parseNavConfigSnapshot({
      sha256, writable: true, unreadable: ["controller_node.w_max"],
      values: { controller_node: { v_max: 0.5, v_avoid: null, w_max: null }, obstacle_monitor: { stop_zone_x_m: 0.3 } },
      sources: { controller_node: { v_max: "robot.local.yaml", v_avoid: null, w_max: null }, obstacle_monitor: { stop_zone_x_m: "robot.yaml" } },
    });
    expect(snapshot?.values.get(nameOf("v_max"))).toBe(0.5);
    expect(snapshot?.sources.get(nameOf("v_max"))).toBe("robot.local.yaml");
    expect(snapshot?.sources.get(nameOf("stop_zone_x_m"))).toBe("robot.yaml");
    expect(navConfigFileValueText(itemOf("v_max"), snapshot ?? undefined)).toBe("設定ファイルの値: 0.50 m/s（robot.local.yaml で上書き）");
    expect(navConfigFileValueText(itemOf("stop_zone_x_m"), snapshot ?? undefined)).toBe("設定ファイルの値: 0.30 m（robot.yaml）");
    expect(navConfigFileValueText(itemOf("v_avoid"), snapshot ?? undefined)).toContain("書かれていません");
    expect(navConfigFileValueText(itemOf("w_max"), snapshot ?? undefined)).toContain("画面からは変えられません");
    expect(snapshot?.values.has(nameOf("v_avoid"))).toBe(false);
    expect(snapshot?.values.get(nameOf("stop_zone_x_m"))).toBe(0.3);
    expect(snapshot?.unreadableNames.has(nameOf("w_max"))).toBe(true);
    expect(snapshot?.isWritable).toBe(true);
  });

  test("形が違う返事は null", () => {
    expect(parseNavConfigSnapshot(null)).toBeNull();
    expect(parseNavConfigSnapshot({ sha256: "x", values: {} })).toBeNull();
    expect(parseNavConfigSnapshot({ sha256, values: { controller_node: 1 } })).toBeNull();
    expect(parseNavConfigSnapshot({ sha256, values: { controller_node: { v_max: 0.3 } } })).toBeNull(); // 出どころが無い（古い service-manager）
    expect(parseNavConfigSnapshot({ sha256, values: { controller_node: { v_max: 0.3 } }, sources: { controller_node: { v_max: "other.yaml" } } })).toBeNull();
    expect(parseNavConfigSnapshot([])).toBeNull();
  });
});

describe("保存する項目", () => {
  test("ファイルの値と同じ項目は入らず、違う項目は変更前（ファイルの値）→ 変更後になる", () => {
    const request = buildNavConfigChangeRequest(textsOf({ v_max: "0.30", w_max: "0.5" }), snapshotOf({ [nameOf("v_max")]: 0.3, [nameOf("w_max")]: 0.4 }));
    expect(request.inputErrors.size).toBe(0);
    expect(request.changes.map(navConfigChangeLine)).toEqual(["旋回の最大の速さ: 0.40 rad/s → 0.50 rad/s"]);
  });

  test("ファイルに無い項目は、入れれば追記の変更になる（変更前は「書かれていない」）", () => {
    const request = buildNavConfigChangeRequest(textsOf({ v_avoid: "0.2" }), snapshotOf({}));
    expect(request.changes).toHaveLength(1);
    expect(request.changes[0]?.before).toBeNull();
    expect(request.changes.map(navConfigChangeLine)).toEqual(["避けているときの速さ: （書かれていない） → 0.20 m/s"]);
  });

  test("範囲の外・数でない入力・編集できない書き方の項目は、変更に入れず理由を出す", () => {
    const request = buildNavConfigChangeRequest(
      textsOf({ v_max: "0.9", w_max: "abc", v_avoid: "0.2" }),
      snapshotOf({ [nameOf("v_avoid")]: 0.3 }, { unreadableNames: new Set([nameOf("v_avoid")]) }),
    );
    expect(request.changes).toEqual([]);
    expect(request.inputErrors.get(nameOf("v_max"))).toContain("範囲の外です");
    expect(request.inputErrors.get(nameOf("w_max"))).toBe("数を入れてください");
    expect(request.inputErrors.get(nameOf("v_avoid"))).toContain("画面からは変えられません");
  });

  test("安全に関わる値を小さくできる（実行時には拒まれる方向）。画面は止めず、確認の画面で注意する", () => {
    const request = buildNavConfigChangeRequest(textsOf({ inflation_radius_m: "0.1" }), snapshotOf({ [nameOf("inflation_radius_m")]: 0.3 }));
    expect(request.inputErrors.size).toBe(0);
    expect(request.changes).toHaveLength(1);
  });

  test("送る本文は、読んだファイルのハッシュと、ノード名・名前・値だけ", () => {
    const request = buildNavConfigChangeRequest(textsOf({ v_max: "0.5", arc_candidate_count: "21" }), snapshotOf({ [nameOf("v_max")]: 0.3, [nameOf("arc_candidate_count")]: 15 }));
    expect(buildNavConfigSaveBody(snapshotOf({}), request.changes)).toEqual({
      base_sha256: sha256,
      changes: [{ node: "controller_node", name: "v_max", value: 0.5 }, { node: "controller_node", name: "arc_candidate_count", value: 21 }],
    });
  });
});

describe("確認の画面の注意", () => {
  const warningsFor = (shortName: string, before: number | null, after: number): string => navConfigWarnings([{ item: itemOf(shortName), before, after }]).join("\n");

  test("いつも、robot.local.yaml に書くこと（robot.yaml は書かない）・写しを作ること・lightnav が重ねて読む版でだけ効くこと・反映は起動し直しのあとであることを書く", () => {
    const text = warningsFor("w_max", 0.4, 0.5);
    expect(text).toContain("robot.local.yaml に書きます（robot.yaml は書きません）");
    expect(text).toContain("robot.local.yaml.bak-<日時>-viewer");
    expect(text).toContain("重ねて読む版でだけ、値が効きます");
    expect(text).toContain("起動し直すとロボットは止まります");
    expect(text).not.toContain("deploy.sh");
  });

  test("安全に関わる値（大きくする方向だけの値）を小さくするときは、実行時には小さくできない値だと書く", () => {
    expect(warningsFor("stop_zone_x_m", 0.3, 0.2)).toContain("止まる範囲が短くなります");
    expect(warningsFor("stop_zone_x_m", 0.3, 0.2)).toContain("実行時には小さくできない値");
    expect(warningsFor("stop_zone_x_m", 0.3, 0.5)).not.toContain("止まる範囲が短くなります");
  });

  test("速さを上げるときと、safety_gate の上限で頭打ちになる項目と、ファイルに無い項目を足すときの注意", () => {
    expect(warningsFor("v_max", 0.3, 0.5)).toContain("自動走行の最大の速さが上がります");
    expect(warningsFor("v_max", 0.3, 0.5)).toContain("safety_gate の上限で頭打ち");
    expect(warningsFor("v_avoid", null, 0.2)).toContain("設定ファイルにまだ無い項目を足します");
    expect(warningsFor("local_goal_distance_m", 2.5, 3)).toContain("PR #118（局所経路）より前の版のロボットでは、書いても効きません");
    expect(warningsFor("v_max", 0.3, 0.5)).not.toContain("PR #118");
  });

  test("memory_unobserved_max_age_s は develop にも PR #118 にも無いので、書いても効かない場合があると書く", () => {
    expect(warningsFor("memory_unobserved_max_age_s", 30, 60)).toContain("書いても効かない場合があります");
  });

  test("安全側にしか変えられない値を 0 にするときは、ユーザー決定で下限は付けないが、判定の余裕がなくなると書く", () => {
    expect(validateTuningInput(itemOf("stop_zone_x_m"), "0")).toBeNull();
    expect(warningsFor("stop_zone_x_m", 0.3, 0)).toContain("0 にします。この判定の余裕（範囲）がなくなります");
    expect(warningsFor("stop_zone_x_m", 0.3, 0)).toContain("実行時には小さくできない値");
    expect(warningsFor("stop_zone_x_m", 0.3, 0.2)).not.toContain("0 にします");
  });

  test("nav の起動し直しの確認には、ロボットが止まること・走行中は断られること・safety_gate を先に deactivate すること・active の確認を書く", () => {
    const text = restartConfirmationWarnings.join("\n");
    expect(text).toContain("ロボットは止まります");
    expect(text).toContain("走行中・計画中・一時停止中");
    expect(text).toContain("safety_gate を deactivate");
    expect(text).toContain("すべて active");
  });
});

describe("押せない理由", () => {
  const request = buildNavConfigChangeRequest(textsOf({ w_max: "0.5" }), snapshotOf({ [nameOf("w_max")]: 0.4 }));
  const ready = { isWriteEnabled: true, hasWritingConnection: true, isBusy: false, snapshot: snapshotOf({ [nameOf("w_max")]: 0.4 }), request };

  test("すべて満たせば押せる", () => {
    expect(navConfigSaveBlockedReason(ready)).toBeNull();
  });

  test.each([
    ["書き込みのスイッチが無効", { isWriteEnabled: false }, "書き込みのスイッチが無効です"],
    ["閲覧先を変えている", { hasWritingConnection: false }, "閲覧先を変えているので"],
    ["ファイルを読めていない", { snapshot: undefined }, "設定ファイルを読めていません"],
    ["読み取り専用", { snapshot: snapshotOf({}, { isWritable: false }) }, "読み取り専用"],
    ["操作の最中", { isBusy: true }, "返事を待っています"],
    ["変更が無い", { request: { inputErrors: new Map(), changes: [] } }, "同じです"],
    ["入力に問題", { request: { inputErrors: new Map([["x", "y"]]), changes: [] } }, "入力に問題"],
  ])("%s", (_label, override, expected) => {
    expect(navConfigSaveBlockedReason({ ...ready, ...override })).toContain(expected);
  });

  test("mission の feedback が新しくて、走行中・計画中・一時停止中なら、起動し直しを押せない（IDLE・古い値・未受信は押せる）", () => {
    const threshold = 5000;
    expect(missionRestartBlockedReason("FOLLOWING", 100, threshold)).toContain("走行中です（FOLLOWING）");
    expect(missionRestartBlockedReason("PLANNING", 100, threshold)).toContain("走行中です（PLANNING）");
    expect(missionRestartBlockedReason("PAUSED", 100, threshold)).toContain("一時停止中");
    expect(missionRestartBlockedReason("PAUSED", threshold, threshold)).toContain("一時停止中"); // ちょうどの値はまだ新しい
    expect(missionRestartBlockedReason("FOLLOWING", threshold + 1, threshold)).toBeNull(); // 出なくなった = 終わった mission の最後の値
    expect(missionRestartBlockedReason("IDLE", 100, threshold)).toBeNull();
    expect(missionRestartBlockedReason(undefined, undefined, threshold)).toBeNull();
    expect(missionRestartBlockedReason(5, 100, threshold)).toBeNull();
    const ready = { isWriteEnabled: true, hasWritingConnection: true, isBusy: false };
    expect(navRestartBlockedReason({ ...ready, missionReason: missionRestartBlockedReason("FOLLOWING", 100, threshold) })).toContain("走行中です");
    expect(navRestartBlockedReason({ ...ready, missionReason: null })).toBeNull();
  });

  test("nav の起動し直しも、スイッチ・閲覧先・操作の最中で押せない", () => {
    expect(navRestartBlockedReason({ isWriteEnabled: true, hasWritingConnection: true, isBusy: false })).toBeNull();
    expect(navRestartBlockedReason({ isWriteEnabled: false, hasWritingConnection: true, isBusy: false })).toContain("スイッチ");
    expect(navRestartBlockedReason({ isWriteEnabled: true, hasWritingConnection: false, isBusy: false })).toContain("閲覧先");
    expect(navRestartBlockedReason({ isWriteEnabled: true, hasWritingConnection: true, isBusy: true })).toContain("返事");
  });
});

describe("保存の返事", () => {
  test("robot.local.yaml を新しく作ったとき（写しが無い）も取り込む", () => {
    const result = parseNavConfigSaveResult({ ok: true, backup: null, is_created: true, sha256, diff: "+x\n", changes: [] });
    expect(result).toMatchObject({ backupName: null, isCreated: true });
  });

  test("差分・写しの名前・変更の一覧を取り込む。形が違えば null", () => {
    const result = parseNavConfigSaveResult({
      ok: true, backup: "robot.local.yaml.bak-20261202T000000Z-viewer", sha256, diff: "-a\n+b\n",
      changes: [{ node: "controller_node", name: "v_max", before: 0.3, after: 0.5 }, { node: "controller_node", name: "v_avoid", before: null, after: 0.2 }],
    });
    expect(result?.backupName).toBe("robot.local.yaml.bak-20261202T000000Z-viewer");
    expect(result?.changes[1]?.before).toBeNull();
    expect(parseNavConfigSaveResult({ ok: true })).toBeNull();
    expect(parseNavConfigSaveResult({ ok: true, backup: "b", sha256, diff: "", changes: [{ node: 1 }] })).toBeNull();
  });
});
