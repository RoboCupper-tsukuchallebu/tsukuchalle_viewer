// @vitest-environment happy-dom
import { WebSocket as NodeWebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import { tuningItems } from "../../src/control/lightnavTuning.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountLightnavTuningSection } from "../../src/panels/parameters/lightnavTuningSection.ts";
import { FakeFoxgloveServer, type FakeParameterModel, type FakeParameterRule } from "../support/fakeFoxgloveServer.ts";

let server: FakeFoxgloveServer;
let client: FoxgloveClient | undefined;
let writeGate: WriteGate;
let container: HTMLElement;
let disposeSection: (() => void) | undefined;

const nameOf = (shortName: string): string => {
  const found = tuningItems.find((item) => item.shortName === shortName);
  if (found === undefined) {
    throw new Error(`項目が無い: ${shortName}`);
  }
  return found.parameterName;
};

/** ロボット（ノード）の偽のモデル。起動時の値 = 最初の値。memory_unobserved_max_age_s は develop に無いので返さない。 */
function robotModel(): FakeParameterModel {
  const startup: Record<string, [number, FakeParameterRule["valueType"], FakeParameterRule["direction"]]> = {
    inflation_radius_m: [0.4, "double", "increase-only"],
    blind_radius_m: [0.6, "double", "increase-only"],
    memory_max_age_s: [30, "double", "increase-only"],
    memory_max_range_m: [0.1, "double", "read-only"],
    arc_length_m: [2, "double", "increase-only"],
    arc_candidate_count: [15, "integer", "both"],
    v_avoid: [0.25, "double", "both"],
    w_max: [0.4, "double", "both"],
    default_arrival_radius_m: [1, "double", "both"],
    final_arrival_radius_m: [0.5, "double", "both"],
  };
  const values: Record<string, number> = {};
  const rules: Record<string, FakeParameterRule> = {};
  for (const [shortName, [value, valueType, direction]] of Object.entries(startup)) {
    values[nameOf(shortName)] = value;
    rules[nameOf(shortName)] = { valueType, direction, startupValue: value };
  }
  return { values, writableLimitNames: {}, isResponding: true, isRejectingEverything: false, rules, absentNames: [nameOf("memory_unobserved_max_age_s")] };
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`時間内に満たされませんでした: ${label}`);
}

function field(shortName: string, role: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-tuning="${shortName}-${role}"]`);
  if (element === null) {
    throw new Error(`要素が無い: ${shortName}-${role}`);
  }
  return element;
}

const current = (shortName: string): string => field(shortName, "current").textContent;
const reason = (): string => container.querySelector('[data-tuning="reason"]')?.textContent ?? "";
const result = (): string => container.querySelector('[data-tuning="result"]')?.textContent ?? "";
const applyButton = (): HTMLButtonElement => {
  const found = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === "調整を適用");
  if (found === undefined) {
    throw new Error("適用のボタンが無い");
  }
  return found;
};
const setRequests = (): Record<string, unknown>[] => server.jsonReceived("setParameters");
const confirmDialog = (): Element | null => document.querySelector('[role="dialog"]');
const clickDialog = (role: "confirm" | "cancel"): void => {
  document.querySelector<HTMLButtonElement>(`[data-role="${role}"]`)?.click();
};

function typeValue(shortName: string, text: string): void {
  const input = field(shortName, "input") as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function applyAndConfirm(): Promise<void> {
  applyButton().click();
  await waitUntil(() => confirmDialog() !== null, "確認の画面");
  clickDialog("confirm");
}

async function mountWithRobot(model = robotModel(), hasWritingConnection = true): Promise<void> {
  server.parameterModel = model;
  client = new FoxgloveClient({
    url: server.url,
    initialReconnectDelayMs: 10,
    maximumReconnectDelayMs: 40,
    createWebSocket: (url, protocols) => new NodeWebSocket(url, protocols) as unknown as WebSocket,
  });
  client.connect();
  await waitUntil(() => client?.state === "connected", "接続");
  server.sendJson({ op: "serverInfo", name: "fake", capabilities: ["parameters"], supportedEncodings: [], sessionId: "s" });
  await waitUntil(() => client?.hasCapability("parameters") === true, "serverInfo");
  const context = { connections: { writing: hasWritingConnection ? client : null }, writeGate } as unknown as PanelContext;
  disposeSection = mountLightnavTuningSection(container, context);
}

beforeEach(async () => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  writeGate = new WriteGate();
  server = await FakeFoxgloveServer.start();
});

afterEach(async () => {
  disposeSection?.();
  disposeSection = undefined;
  client?.close();
  client = undefined;
  document.body.replaceChildren();
  await server.stop();
});

describe("表示", () => {
  test("今の値・単位・方向の制約が出る。表示だけの項目には入力欄が無く、ロボットに無い名前は「読めていません」と出る", async () => {
    // Arrange・Act
    await mountWithRobot();
    await waitUntil(() => current("inflation_radius_m").includes("0.40 m"), "今の値");

    // Assert
    expect(current("w_max")).toBe("今の値: 0.40 rad/s");
    expect(current("arc_candidate_count")).toBe("今の値: 15 本");
    expect(current("memory_max_range_m")).toBe("今の値: 0.10 m");
    expect(container.querySelector('[data-tuning="memory_max_range_m-input"]')).toBeNull();
    expect(field("memory_max_range_m", "constraint").textContent).toContain("実行時には変えられません");
    expect(field("inflation_radius_m", "constraint").textContent).toContain("大きくする方向だけ");
    expect(field("w_max", "constraint").textContent).toContain("大きくも小さくもできます");
    expect(current("memory_unobserved_max_age_s")).toContain("読めていません");
    expect((field("inflation_radius_m", "input") as HTMLInputElement).value).toBe("0.40");
  });

  test("書き込み用の接続が無い（閲覧先を変えている）ときは、使えないと出す", async () => {
    // Arrange・Act
    await mountWithRobot(robotModel(), false);

    // Assert
    expect(result()).toContain("書き込み用の接続がありません");
    expect(applyButton().disabled).toBe(true);
  });
});

describe("書き込みのスイッチと確認の画面", () => {
  test("スイッチが無効なら、値を入れても適用できない。有効にすると押せる", async () => {
    // Arrange
    await mountWithRobot();
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");

    // Act
    typeValue("w_max", "0.5");

    // Assert
    expect(applyButton().disabled).toBe(true);
    expect(reason()).toBe("書き込みのスイッチが無効です");
    writeGate.enable();
    expect(applyButton().disabled).toBe(false);
  });

  test("確認の画面に「前 → 後」の一覧と、再起動で戻る注意が出る。取り消すと送らない", async () => {
    // Arrange
    await mountWithRobot();
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");
    writeGate.enable();
    typeValue("w_max", "0.55");
    typeValue("inflation_radius_m", "0.8");

    // Act
    applyButton().click();
    await waitUntil(() => confirmDialog() !== null, "確認の画面");
    const dialogText = confirmDialog()?.textContent ?? "";
    clickDialog("cancel");
    await waitUntil(() => confirmDialog() === null, "確認の画面が閉じる");

    // Assert
    expect(dialogText).toContain("障害物を膨らませる幅: 0.40 m → 0.80 m");
    expect(dialogText).toContain("旋回の最大の速さ: 0.40 rad/s → 0.55 rad/s");
    expect(dialogText).toContain("設定ファイルの値に戻ります");
    expect(dialogText).toContain("旋回が速くなります");
    expect(setRequests()).toHaveLength(0);
  });

  test("確認の画面を開いている間にスイッチが無効になったら、送らない", async () => {
    // Arrange
    await mountWithRobot();
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");
    writeGate.enable();
    typeValue("w_max", "0.5");
    applyButton().click();
    await waitUntil(() => confirmDialog() !== null, "確認の画面");

    // Act
    writeGate.disable();
    clickDialog("confirm");
    await waitUntil(() => confirmDialog() === null, "確認の画面が閉じる");

    // Assert
    expect(setRequests()).toHaveLength(0);
  });
});

describe("適用", () => {
  test("小数は float64 つきで、整数（本数）は型の印なしで送られ、読み戻した値が出る", async () => {
    // Arrange
    await mountWithRobot();
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");
    writeGate.enable();
    typeValue("arc_length_m", "3");
    typeValue("arc_candidate_count", "21");
    typeValue("final_arrival_radius_m", "1");

    // Act
    await applyAndConfirm();
    await waitUntil(() => result().includes("変えました"), "結果");

    // Assert
    expect(setRequests()).toHaveLength(1);
    expect(setRequests()[0]?.["parameters"]).toEqual([
      { name: nameOf("arc_length_m"), value: 3, type: "float64" },
      { name: nameOf("arc_candidate_count"), value: 21 },
      { name: nameOf("final_arrival_radius_m"), value: 1, type: "float64" },
    ]);
    expect(current("arc_length_m")).toBe("今の値: 3.00 m");
    expect(current("arc_candidate_count")).toBe("今の値: 21 本");
    expect(result()).not.toContain("受け付けませんでした");
  });

  test("起動時の値より小さくして拒まれると、受け付けませんでした・今の値・制約・入力が残る。入れ直して通る", async () => {
    // Arrange
    await mountWithRobot();
    await waitUntil(() => current("inflation_radius_m").includes("0.40"), "今の値");
    writeGate.enable();
    typeValue("inflation_radius_m", "0.2");

    // Act
    await applyAndConfirm();
    await waitUntil(() => result().includes("受け付けませんでした"), "結果");

    // Assert
    expect(result()).toContain("今の値: 0.40 m");
    expect(result()).toContain("起動時の値より小さい値は受け付けられません");
    expect((field("inflation_radius_m", "input") as HTMLInputElement).value).toBe("0.2");

    // Act（大きくする）
    typeValue("inflation_radius_m", "0.6");
    await applyAndConfirm();
    await waitUntil(() => result().includes("変えました"), "2 回目の結果");
    expect(current("inflation_radius_m")).toBe("今の値: 0.60 m");

    // Act（一度大きくしたあと、起動時の値へ戻すのは通る。画面は今の値より小さいというだけで止めない）
    typeValue("inflation_radius_m", "0.4");
    expect(applyButton().disabled).toBe(false);
    await applyAndConfirm();
    await waitUntil(() => current("inflation_radius_m") === "今の値: 0.40 m", "起動時の値に戻る");
  });

  test("範囲の外・整数でない値は、その項目の下に理由を出し、適用できない", async () => {
    // Arrange
    await mountWithRobot();
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");
    writeGate.enable();

    // Act
    typeValue("arc_candidate_count", "7.5");

    // Assert
    expect(field("arc_candidate_count", "error").textContent).toBe("整数を入れてください");
    expect(applyButton().disabled).toBe(true);
    expect(reason()).toBe("入力に問題があります");
    typeValue("arc_candidate_count", "0");
    expect(field("arc_candidate_count", "error").textContent).toContain("範囲の外です");
    expect(setRequests()).toHaveLength(0);
  });

  test("確認の画面を開いている間にロボットの値が読み直されて変わったら、確認した内容では送らない", async () => {
    // Arrange
    const model = robotModel();
    await mountWithRobot(model);
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");
    writeGate.enable();
    typeValue("w_max", "0.5");
    applyButton().click();
    await waitUntil(() => confirmDialog() !== null, "確認の画面");
    model.values[nameOf("w_max")] = 0.45; // 別の人が変えた
    await waitUntil(() => current("w_max").includes("0.45"), "読み直し", 6000);

    // Act
    clickDialog("confirm");
    await waitUntil(() => result().includes("もう一度確認してください"), "結果");

    // Assert
    expect(setRequests()).toHaveLength(0);
  }, 10_000);

  test("空の返事は受け付けたことにしない。入力は残る", async () => {
    // Arrange
    const model = robotModel();
    model.isReturningEmptyListForSet = true;
    await mountWithRobot(model);
    await waitUntil(() => current("w_max").includes("0.40"), "今の値");
    writeGate.enable();
    typeValue("w_max", "0.5");

    // Act
    await applyAndConfirm();
    await waitUntil(() => result().includes("受け付けませんでした"), "結果");

    // Assert
    expect(current("w_max")).toBe("今の値: 0.40 rad/s");
    expect((field("w_max", "input") as HTMLInputElement).value).toBe("0.5");
  });
});
