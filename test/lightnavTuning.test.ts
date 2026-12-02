import { describe, expect, test } from "vitest";
import {
  buildTuningChangeRequest,
  buildTuningParameters,
  confirmationWarnings,
  constraintText,
  formatTuningValue,
  isTuningReadingStale,
  judgeTuningResponse,
  parseTuningValues,
  rejectionHint,
  tuningApplyBlockedReason,
  tuningItems,
  tuningReadRequests,
  validateTuningInput,
  type TuningApplyConditionInput,
  type TuningItem,
} from "../src/control/lightnavTuning.ts";

function itemNamed(shortName: string): TuningItem {
  const found = tuningItems.find((item) => item.shortName === shortName);
  if (found === undefined) {
    throw new Error(`項目が無い: ${shortName}`);
  }
  return found;
}

const currentValuesOf = (entries: Record<string, number>): Map<string, number> => new Map(Object.entries(entries).map(([shortName, value]) => [itemNamed(shortName).parameterName, value]));
const textsOf = (entries: Record<string, string>): Map<string, string> => new Map(Object.entries(entries).map(([shortName, text]) => [itemNamed(shortName).parameterName, text]));

describe("項目の表", () => {
  test("名前と方向が、lightnav の README・ノードの検証（develop と、局所経路は PR #118）と合っている", () => {
    // Arrange・Act
    const summary = tuningItems.map((item) => `${item.parameterName} ${item.valueType} ${item.direction}`);

    // Assert
    expect(summary).toEqual([
      "/obstacle_monitor.inflation_radius_m double increase-only",
      "/obstacle_monitor.blind_radius_m double increase-only",
      "/obstacle_monitor.memory_max_age_s double increase-only",
      "/obstacle_monitor.memory_unobserved_max_age_s double increase-only",
      "/obstacle_monitor.memory_max_range_m double read-only",
      "/obstacle_monitor.stop_zone_x_m double increase-only",
      "/obstacle_monitor.stop_zone_y_half_m double increase-only",
      "/obstacle_monitor.slow_zone_x_m double increase-only",
      "/obstacle_monitor.slow_zone_y_half_m double increase-only",
      "/controller_node.v_max double both",
      "/controller_node.arc_length_m double increase-only",
      "/controller_node.arc_candidate_count integer both",
      "/controller_node.v_avoid double both",
      "/controller_node.w_max double both",
      "/controller_node.local_plan_enabled boolean read-only",
      "/controller_node.local_goal_distance_m double both",
      "/controller_node.local_plan_min_clearance_m double increase-only",
      "/controller_node.local_plan_full_speed_clearance_m double increase-only",
      "/controller_node.local_plan_speed_check_m double both",
      "/lightnav_mission.default_arrival_radius_m double both",
      "/lightnav_mission.final_arrival_radius_m double both",
    ]);
  });

  test("読み直しはノードごとに別の要求にし、ロボットの版によって無い名前はさらに別に頼む（一緒に入った組は 1 つの要求）", () => {
    // Arrange・Act
    const requests = tuningReadRequests();

    // Assert
    expect(requests).toHaveLength(6);
    expect(requests[0]).not.toContain(itemNamed("memory_unobserved_max_age_s").parameterName);
    expect(requests[0]).toContain(itemNamed("inflation_radius_m").parameterName);
    expect(requests[0]).toContain(itemNamed("stop_zone_x_m").parameterName);
    expect(requests[1]).toContain(itemNamed("w_max").parameterName);
    expect(requests[1]).toContain(itemNamed("v_max").parameterName);
    expect(requests[1]).not.toContain(itemNamed("local_plan_enabled").parameterName);
    expect(requests[2]).toContain(itemNamed("final_arrival_radius_m").parameterName);
    expect(requests[3]).toEqual([itemNamed("memory_unobserved_max_age_s").parameterName]);
    expect(requests[4]).toEqual(["local_plan_enabled", "local_goal_distance_m", "local_plan_min_clearance_m"].map((name) => itemNamed(name).parameterName));
    expect(requests[5]).toEqual(["local_plan_full_speed_clearance_m", "local_plan_speed_check_m"].map((name) => itemNamed(name).parameterName));
    for (const request of requests) {
      expect(new Set(request.map((name) => name.split(".")[0])).size).toBe(1);
    }
  });

  test("w_max と v_avoid の画面の上限は、safety_gate の ceiling（0.6 rad/s・0.8 m/s）に合わせる", () => {
    expect(itemNamed("w_max").maximum).toBe(0.6);
    expect(itemNamed("v_avoid").maximum).toBe(0.8);
    expect(validateTuningInput(itemNamed("w_max"), "0.61")).toContain("範囲の外です");
    expect(validateTuningInput(itemNamed("v_avoid"), "0.8")).toBeNull();
  });

  test("v_max の画面の上限は safety_gate の v_max（0.8 m/s）に合わせ、safety_gate の上限で頭打ちになる注意を出す", () => {
    expect(itemNamed("v_max").maximum).toBe(0.8);
    expect(validateTuningInput(itemNamed("v_max"), "0.85")).toContain("範囲の外です");
    expect(validateTuningInput(itemNamed("v_max"), "0")).toContain("範囲の外です");
    expect(confirmationWarnings([{ item: itemNamed("v_max"), before: 0.3, after: 0.5 }]).join("\n")).toContain("safety_gate の上限で頭打ち");
  });

  test("local_plan_enabled は表示だけの真偽値で、読み取りでは 有効 / 無効 にし、入力・変更の対象にしない", () => {
    // Arrange
    const item = itemNamed("local_plan_enabled");

    // Act
    const values = parseTuningValues([
      { name: item.parameterName, value: true },
      { name: itemNamed("local_goal_distance_m").parameterName, value: 2.5, type: "float64" },
    ]);
    const request = buildTuningChangeRequest(textsOf({ local_plan_enabled: "0" }), currentValuesOf({ local_plan_enabled: 1 }));

    // Assert
    expect(values.get(item.parameterName)).toBe(1);
    expect(formatTuningValue(item, 1)).toBe("有効");
    expect(formatTuningValue(item, 0)).toBe("無効");
    expect(parseTuningValues([{ name: item.parameterName, value: 1 }]).size).toBe(0); // 数は真偽値として読まない
    expect(request.changes).toEqual([]);
  });

  test("ゾーンの 4 項目は、大きくする方向だけで、0 を選べる。局所経路の速さの 2 項目は、読み取りが無い版もある", () => {
    for (const name of ["stop_zone_x_m", "stop_zone_y_half_m", "slow_zone_x_m", "slow_zone_y_half_m"]) {
      expect(itemNamed(name).direction).toBe("increase-only");
      expect(validateTuningInput(itemNamed(name), "0")).toBeNull();
    }
    expect(itemNamed("local_plan_full_speed_clearance_m").isOptionalOnRobot).toBe(true);
    expect(itemNamed("local_plan_speed_check_m").isOptionalOnRobot).toBe(true);
    expect(itemNamed("v_max").isOptionalOnRobot).toBe(false);
  });

  test("説明に、ビューアが知らない起動時の値・設定ファイルの値を書いていない", () => {
    // Arrange・Act・Assert
    for (const item of tuningItems) {
      expect(`${item.label}${item.description}${constraintText(item)}`).not.toMatch(/既定|デフォルト/);
    }
  });
});

describe("読み戻し", () => {
  test("読める名前だけ取り出す。無い名前・数でない値・整数でない値は無視する（全部そろわなくてよい）", () => {
    // Arrange
    const parameters = [
      { name: itemNamed("inflation_radius_m").parameterName, value: 0.5, type: "float64" as const },
      { name: itemNamed("blind_radius_m").parameterName, value: "x" },
      { name: itemNamed("arc_candidate_count").parameterName, value: 7.5 },
      { name: itemNamed("w_max").parameterName, value: Number.NaN },
      { name: itemNamed("v_avoid").parameterName, value: 0.25 },
    ];

    // Act
    const values = parseTuningValues(parameters);

    // Assert
    expect([...values]).toEqual([
      [itemNamed("inflation_radius_m").parameterName, 0.5],
      [itemNamed("v_avoid").parameterName, 0.25],
    ]);
  });

  test("古さは、項目ごとの最後に読めた時刻で決まる", () => {
    expect(isTuningReadingStale(undefined, 10_000)).toBe(true);
    expect(isTuningReadingStale({ value: 1, readAtMs: 5_000 }, 9_000)).toBe(false);
    expect(isTuningReadingStale({ value: 1, readAtMs: 5_000 }, 10_001)).toBe(true);
  });
});

describe("入力の検査", () => {
  test.each([
    ["inflation_radius_m", "0", null],
    ["inflation_radius_m", "0.4", null],
    ["inflation_radius_m", "-0.1", "範囲の外です"],
    ["inflation_radius_m", "9", "範囲の外です"],
    ["inflation_radius_m", "", "数を入れてください"],
    ["inflation_radius_m", "abc", "数を入れてください"],
    ["memory_max_age_s", "0", "範囲の外です"],
    ["arc_candidate_count", "15", null],
    ["arc_candidate_count", "0", "範囲の外です"],
    ["arc_candidate_count", "7.5", "整数を入れてください"],
    ["w_max", "1e999", "数を入れてください"],
  ])("%s に %j を入れると %j", (shortName, text, expected) => {
    // Arrange・Act
    const result = validateTuningInput(itemNamed(shortName), text);

    // Assert
    if (expected === null) {
      expect(result).toBeNull();
    } else {
      expect(result).toContain(expected);
    }
  });
});

describe("送る内容", () => {
  test("変わるものだけが入り、今の値と同じ・触っていない・表示だけの項目は入らない", () => {
    // Arrange
    const currentValues = currentValuesOf({ inflation_radius_m: 0.4, blind_radius_m: 0.6, memory_max_range_m: 0.1, w_max: 0.4 });
    const texts = textsOf({ inflation_radius_m: "0.8", blind_radius_m: "0.60", memory_max_range_m: "5" });

    // Act
    const request = buildTuningChangeRequest(texts, currentValues);

    // Assert
    expect(request.inputErrors.size).toBe(0);
    expect(request.changes.map((change) => [change.item.shortName, change.before, change.after])).toEqual([["inflation_radius_m", 0.4, 0.8]]);
  });

  test("今の値が読めていない項目は、入力があっても変える項目に入らない", () => {
    const request = buildTuningChangeRequest(textsOf({ w_max: "0.5" }), currentValuesOf({}));
    expect(request.changes).toEqual([]);
  });

  test("入力に問題があれば、その項目の理由を返し、変える項目に入れない", () => {
    const request = buildTuningChangeRequest(textsOf({ arc_candidate_count: "7.5", w_max: "0.5" }), currentValuesOf({ arc_candidate_count: 15, w_max: 0.4 }));
    expect(request.inputErrors.get(itemNamed("arc_candidate_count").parameterName)).toBe("整数を入れてください");
    expect(request.changes.map((change) => change.item.shortName)).toEqual(["w_max"]);
  });

  test("小数にはどんな値にも float64 を付け、整数の項目には付けない", () => {
    // Arrange
    const request = buildTuningChangeRequest(textsOf({ arc_length_m: "3", arc_candidate_count: "21", final_arrival_radius_m: "1" }), currentValuesOf({ arc_length_m: 2, arc_candidate_count: 15, final_arrival_radius_m: 0.5 }));

    // Act
    const parameters = buildTuningParameters(request.changes);

    // Assert
    expect(parameters).toEqual([
      { name: "/controller_node.arc_length_m", value: 3, type: "float64" },
      { name: "/controller_node.arc_candidate_count", value: 21 },
      { name: "/lightnav_mission.final_arrival_radius_m", value: 1, type: "float64" },
    ]);
    expect(JSON.stringify(parameters[0])).toContain('"value":3,');
    expect(JSON.stringify(parameters[1])).not.toContain("type");
  });

  test("ロボットの値の桁が表示より多くても、丸めた表示のままなら変更として送らない", () => {
    const request = buildTuningChangeRequest(textsOf({ inflation_radius_m: "0.42", w_max: "0.45" }), currentValuesOf({ inflation_radius_m: 0.424, w_max: 0.4 }));
    expect(request.changes.map((change) => change.item.shortName)).toEqual(["w_max"]);
  });

  test("浮動小数点の誤差は、表示の桁数に丸めて取り除く", () => {
    const request = buildTuningChangeRequest(textsOf({ inflation_radius_m: "0.30000000000000004" }), currentValuesOf({ inflation_radius_m: 0.2 }));
    expect(request.changes[0]?.after).toBe(0.3);
  });
});

describe("返事の判定", () => {
  const changes = buildTuningChangeRequest(textsOf({ inflation_radius_m: "0.8", w_max: "0.5" }), currentValuesOf({ inflation_radius_m: 0.4, w_max: 0.4 })).changes;

  test("返ってきた値が頼んだ値と同じなら受け付けられた。違う値・名前が無いときは受け付けられていない", () => {
    // Arrange
    const response = [{ name: itemNamed("inflation_radius_m").parameterName, value: 0.8, type: "float64" as const }];

    // Act
    const judgements = judgeTuningResponse(changes, response);

    // Assert
    expect(judgements.get(itemNamed("inflation_radius_m").parameterName)).toBe("accepted");
    expect(judgements.get(itemNamed("w_max").parameterName)).toBe("rejected");
  });

  test("拒まれたときの補足は、ノードの理由が届かないことと、大きくする方向だけの項目の制約を言う", () => {
    expect(rejectionHint(itemNamed("inflation_radius_m"))).toContain("起動時の値より小さい値は受け付けられません");
    expect(rejectionHint(itemNamed("inflation_radius_m"))).toContain("ロボット側のログ");
    expect(rejectionHint(itemNamed("w_max"))).not.toContain("起動時");
  });
});

describe("確認の画面の注意", () => {
  test("いつでも、走行中に反映されることと、再起動で設定ファイルの値に戻ることを言う", () => {
    const warnings = confirmationWarnings([]);
    expect(warnings.join("\n")).toContain("すぐに反映");
    expect(warnings.join("\n")).toContain("設定ファイルの値に戻ります");
  });

  test("w_max・v_avoid を変えるときは、実際の指令が safety_gate の上限で頭打ちになることを、方向によらず言う", () => {
    // Arrange
    const request = buildTuningChangeRequest(textsOf({ w_max: "0.3", v_avoid: "0.5", arc_length_m: "3" }), currentValuesOf({ w_max: 0.4, v_avoid: 0.25, arc_length_m: 2 }));

    // Act
    const warnings = confirmationWarnings(request.changes);

    // Assert
    expect(warnings.filter((warning) => warning.includes("safety_gate の上限で頭打ち")).map((warning) => warning.split(":")[0])).toEqual(["避けているときの速さ", "旋回の最大の速さ"]);
  });

  test("危ない方向に変えるときだけ、その項目の注意を足す", () => {
    // Arrange
    const request = buildTuningChangeRequest(
      textsOf({ inflation_radius_m: "0.2", w_max: "0.6", v_avoid: "0.1", arc_length_m: "3" }),
      currentValuesOf({ inflation_radius_m: 0.4, w_max: 0.4, v_avoid: 0.25, arc_length_m: 2 }),
    );

    // Act
    const text = confirmationWarnings(request.changes).join("\n");

    // Assert
    expect(text).toContain("障害物を膨らませる幅: 膨らませる幅が小さくなります");
    expect(text).toContain("旋回の最大の速さ: 旋回が速くなります");
    expect(text).not.toContain("避けているときの速さが上がります");
    expect(text).not.toContain("避ける線の長さ: ");
    expect(text).toContain("起動時の値より小さいと、ロボットが受け付けません");
  });
});

describe("「適用」を押せない理由", () => {
  const okRequest = buildTuningChangeRequest(textsOf({ w_max: "0.5" }), currentValuesOf({ w_max: 0.4 }));
  const okInput: TuningApplyConditionInput = {
    isWriteEnabled: true,
    hasWritingConnection: true,
    isWritingConnected: true,
    isParametersAdvertised: true,
    isWaitingForResponse: false,
    request: okRequest,
    hasStaleTarget: false,
  };

  test("すべて満たせば押せる", () => {
    expect(tuningApplyBlockedReason(okInput)).toBeNull();
  });

  test.each([
    [{ hasWritingConnection: false }, "書き込み用の接続がありません"],
    [{ isWriteEnabled: false }, "書き込みのスイッチが無効"],
    [{ isWritingConnected: false }, "接続が切れています"],
    [{ isParametersAdvertised: false }, "パラメータの機能"],
    [{ isWaitingForResponse: true }, "返事を待っています"],
    [{ hasStaleTarget: true }, "古い"],
    [{ request: buildTuningChangeRequest(textsOf({ w_max: "0.4" }), currentValuesOf({ w_max: 0.4 })) }, "今の値と同じ"],
    [{ request: buildTuningChangeRequest(textsOf({ w_max: "x" }), currentValuesOf({ w_max: 0.4 })) }, "入力に問題"],
  ] as [Partial<TuningApplyConditionInput>, string][])("%j のときは「%s」を含む理由で押せない", (override, expected) => {
    expect(tuningApplyBlockedReason({ ...okInput, ...override })).toContain(expected);
  });
});
