// @vitest-environment happy-dom
import { Group, Object3D, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { actionRoot } from "../../src/control/missionClient.ts";
import { describeBehavior } from "../../src/control/waypointArrival.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { createCdrDecoder } from "../../src/decoding/channelDecoder.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { attachOverlays } from "../../src/panels/3d/viewApi.ts";
import { mountPanel } from "../../src/panels/waypoints/index.ts";
import { formatWaypointsYaml } from "../../src/panels/waypoints/waypointYaml.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { waypointStore } from "../../src/store/waypointStore.ts";
import { bridgeGetResultRequestSchema, bridgeGetResultResponseSchema, bridgeSendGoalRequestSchema, bridgeSendGoalResponseSchema } from "../fixtures/bridgeMissionSchemas.ts";
import { resultResponse } from "../fixtures/missionCdr.ts";

function createContext(): PanelContext {
  const connections = createViewerConnections({ viewingUrl: "ws://viewer.example/ws", writingUrl: "ws://viewer.example/ws-control", isViewingUrlOverridden: false });
  const topicStore = new TopicStore();
  return { connections, topicStore, diagnosticsStore: new DiagnosticsStore(), channelBinding: bindClientToTopicStore(connections.viewing, topicStore), writeGate: new WriteGate() };
}

/** 受理する偽の bridge。send_goal の payload を records に残す。 */
function mockAcceptingBridge(context: PanelContext): { sentGoals: Uint8Array[] } {
  const writing = context.connections.writing;
  if (!writing) throw new Error("writing missing");
  vi.spyOn(writing, "state", "get").mockReturnValue("connected");
  const description = (schema: string) => ({ encoding: "cdr", schemaName: "test", schema });
  const acceptedResponse = new Uint8Array([0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  vi.spyOn(writing, "services", "get").mockReturnValue(new Map([
    [1, { id: 1, name: `${actionRoot}/send_goal`, type: "goal", request: description(bridgeSendGoalRequestSchema), response: description(bridgeSendGoalResponseSchema) }],
    [2, { id: 2, name: `${actionRoot}/get_result`, type: "result", request: description(bridgeGetResultRequestSchema), response: description(bridgeGetResultResponseSchema) }],
  ]));
  const sentGoals: Uint8Array[] = [];
  vi.spyOn(writing, "callService").mockImplementation((id, payload) => {
    if (id === 1) sentGoals.push(payload);
    return Promise.resolve({ encoding: "cdr", payload: id === 1 ? acceptedResponse : resultResponse });
  });
  return { sentGoals };
}

let container: HTMLElement;
let dispose: (() => void) | undefined;
let sceneGroup: Group;
let detachOverlays: () => void;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  waypointStore.replaceAll([]);
  sceneGroup = new Group();
  detachOverlays = attachOverlays(sceneGroup);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  detachOverlays();
  waypointStore.replaceAll([]);
  vi.restoreAllMocks();
});

const row = (index: number): HTMLElement => {
  const element = container.querySelectorAll("li")[index];
  if (!element) throw new Error(`${String(index + 1)} 行目がありません`);
  return element;
};
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- 呼ぶ側が要素の型を指定する
const control = <Element extends HTMLElement>(index: number, role: string): Element => {
  const element = row(index).querySelector<Element>(`[data-role="${role}"]`);
  if (!element) throw new Error(`${String(index + 1)} 行目の ${role} がありません`);
  return element;
};
const choose = (index: number, value: string) => {
  const select = control<HTMLSelectElement>(index, "arrival-action");
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
};
const typeInto = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

describe("一覧の各点の、到着時の行動", () => {
  it("行動の選択肢は 通過・止まる・待つ・一時停止・手動区間 の 5 つ", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);

    const options = [...control<HTMLSelectElement>(0, "arrival-action").options].map((option) => [option.value, option.textContent]);

    expect(options).toEqual([["0", "通過（止まらない）"], ["1", "止まる"], ["2", "待つ"], ["3", "一時停止（再開まで）"], ["4", "手動区間（X で自動に戻る）"]]);
    expect(control<HTMLSelectElement>(0, "arrival-action").value).toBe("0");
  });

  it("行動を選ぶと、その点の arrival_action が変わる。待つ秒数は「待つ」のときだけ入力できる", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    expect(control<HTMLInputElement>(0, "wait-seconds").disabled).toBe(true);

    choose(0, "2");
    expect(waypointStore.get()[0]?.arrival_action).toBe(2);
    expect(control<HTMLInputElement>(0, "wait-seconds").disabled).toBe(false);
    typeInto(control<HTMLInputElement>(0, "wait-seconds"), "12.5");
    expect(waypointStore.get()[0]?.wait_s).toBe(12.5);

    choose(0, "3");
    expect(control<HTMLInputElement>(0, "wait-seconds").disabled).toBe(true);
  });

  it("「待つ」から別の行動に変えると、待つ秒数は 0 に戻る（YAML にも確認の画面にも残らない）", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    choose(0, "2");
    typeInto(control<HTMLInputElement>(0, "wait-seconds"), "5");

    choose(0, "1");

    expect(waypointStore.get()[0]).toMatchObject({ arrival_action: 1, wait_s: 0 });
    expect(control<HTMLInputElement>(0, "wait-seconds").value).toBe("0");
    expect(formatWaypointsYaml(waypointStore.get())).not.toContain("wait_s");
    expect(describeBehavior(waypointStore.get()[0] ?? { x: 0, y: 0, arrival_radius_m: 0 })).toBe("止まる");
  });

  it("待つ秒数は 0〜600。範囲外・数でない入力は受け付けず、元の値に戻す", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    choose(0, "2");
    typeInto(control<HTMLInputElement>(0, "wait-seconds"), "600");
    expect(waypointStore.get()[0]?.wait_s).toBe(600);

    for (const invalid of ["601", "-1", "abc"]) {
      typeInto(control<HTMLInputElement>(0, "wait-seconds"), invalid);
      expect(waypointStore.get()[0]?.wait_s, invalid).toBe(600);
      expect(control<HTMLInputElement>(0, "wait-seconds").value, invalid).toBe("600");
    }
  });

  it("向きを合わせるのチェックと向き（度）。向きは rad で持つ", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    choose(0, "1");
    expect(control<HTMLInputElement>(0, "heading-degrees").disabled).toBe(true);

    const checkbox = control<HTMLInputElement>(0, "align-heading");
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(control<HTMLInputElement>(0, "heading-degrees").disabled).toBe(false);
    typeInto(control<HTMLInputElement>(0, "heading-degrees"), "90");

    expect(waypointStore.get()[0]).toMatchObject({ arrival_action: 1, align_heading: true });
    expect(waypointStore.get()[0]?.heading_rad).toBeCloseTo(Math.PI / 2, 12);
    expect(control<HTMLInputElement>(0, "heading-degrees").value).toBe("90.0");
  });

  it("通過のまま向き合わせにすると、その行に理由が出る。止まる行動との向き合わせには理由が出ない", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0, align_heading: true, heading_rad: 0 }, { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 0 }]);

    expect(control(0, "waypoint-problem").textContent).toContain("両立しません");
    expect(control(1, "waypoint-problem").textContent).toBe("");
  });

  it("問題のない点には理由を出さない", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 }]);

    expect(control(0, "waypoint-problem").textContent).toBe("");
  });

  it("YAML から読んだ MANUAL の点は、手動区間として選ばれ、送れない旨は出さない", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 4 }]);

    const select = control<HTMLSelectElement>(0, "arrival-action");
    expect(select.value).toBe("4");
    expect(select.selectedOptions[0]?.textContent).toContain("手動区間");
    expect([...select.options].filter((option) => option.value === "4")).toHaveLength(1);
    expect(control(0, "waypoint-problem").textContent).toBe("");
  });

  it("手動区間を選ぶと arrival_action が 4 になり、待つ秒数は 0 に戻る", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 }]);

    const select = control<HTMLSelectElement>(0, "arrival-action");
    select.value = "4";
    select.dispatchEvent(new Event("change", { bubbles: true }));

    expect(waypointStore.get()[0]).toMatchObject({ arrival_action: 4, wait_s: 0 });
    expect(control(0, "waypoint-problem").textContent).toBe("");
  });
});

describe("3D の向きの矢印", () => {
  const arrows = () => {
    const found: Object3D[] = [];
    sceneGroup.traverse((object) => { if (object.name.startsWith("heading-")) found.push(object); });
    return found;
  };

  it("向き合わせの点にだけ、その点の位置から向きの方へ矢印を出す", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll([
      { x: 1, y: 2, arrival_radius_m: 0 },
      { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: Math.PI / 2 },
    ]);

    const found = arrows();

    expect(found.map((arrow) => arrow.name)).toEqual(["heading-2"]);
    expect([found[0]?.position.x, found[0]?.position.y]).toEqual([3, 4]);
    // ArrowHelper は +Y を軸にして回る。向き π/2（map の +Y）なら、軸は世界の +Y を向く。
    const pointing = new Vector3(0, 1, 0).applyQuaternion(found[0]?.quaternion ?? new Object3D().quaternion);
    expect(pointing.x).toBeCloseTo(0, 6);
    expect(pointing.y).toBeCloseTo(1, 6);
  });

  it("向き合わせを外す・点を消すと、矢印も消える", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll([{ x: 3, y: 4, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 0 }]);
    expect(arrows()).toHaveLength(1);

    waypointStore.setBehavior(0, { align_heading: false });

    expect(arrows()).toEqual([]);
  });
});

describe("送信（lightnav と同じ検査と、行動の欄の送信）", () => {
  const sendButton = () => [...container.querySelectorAll("button")].find((button) => button.textContent === "mission に送信");
  const resultText = () => container.querySelector('[role="status"][data-role="mission-result"]')?.textContent ?? "";

  function sendNow(context: PanelContext): void {
    context.writeGate.enable();
    sendButton()?.click();
  }

  it("lightnav が拒否する点（待つ秒数が範囲外）があると、確認も出さず、送らず、理由を出す", async () => {
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 2, wait_s: 601 }]);

    sendNow(context);

    await vi.waitFor(() => { expect(resultText()).toContain("2 番目: wait_s"); });
    expect(resultText()).toContain("送っていません");
    expect(document.querySelector('[data-role="confirm"]')).toBeNull();
    expect(sentGoals).toEqual([]);
  });

  it("通過と向き合わせの組み合わせは、最後の点でも、確認も出さず、送らず、理由を出す", async () => {
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0, align_heading: true, heading_rad: 1 }]);

    sendNow(context);

    await vi.waitFor(() => { expect(resultText()).toContain("2 番目: align_heading は"); });
    expect(resultText()).toContain("両立しません");
    expect(document.querySelector('[data-role="confirm"]')).toBeNull();
    expect(sentGoals).toEqual([]);
  });

  it("未対応の profile があると、送らず、未対応の理由を出す", async () => {
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0, profile: "narrow" }]);

    sendNow(context);

    await vi.waitFor(() => { expect(resultText()).toContain("profile"); });
    expect(resultText()).toContain("未対応");
    expect(sentGoals).toEqual([]);
  });

  it("向き合わせの点は、確認の画面に向きを出し、確認のあとに heading_rad つきで送る", async () => {
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([
      { x: 1, y: 2, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: Math.PI / 2 },
      { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 2, wait_s: 5, align_heading: true, heading_rad: -1.5 },
    ]);

    sendNow(context);
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).not.toBeNull(); });
    const dialogText = document.querySelector("[role=dialog]")?.textContent ?? "";
    expect(dialogText).toContain("1 番目: 止まる、向き 90.0°");
    expect(sentGoals).toEqual([]);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });

    const decoded = createCdrDecoder(bridgeSendGoalRequestSchema)(sentGoals[0] ?? new Uint8Array()) as { waypoints: { arrival_action: number; align_heading: boolean; heading_rad: number }[] };
    expect(decoded.waypoints.map((point) => [point.arrival_action, point.align_heading])).toEqual([[1, true], [2, true]]);
    expect(decoded.waypoints[0]?.heading_rad).toBeCloseTo(Math.PI / 2, 6);
    expect(decoded.waypoints[1]?.heading_rad).toBeCloseTo(-1.5, 6);
  });

  it("確認の画面に、行動のある点と、最後の通過が止まるに読み替わる旨を出し、送る goal に行動の欄が入る", async () => {
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([
      { x: 1, y: 2, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 },
      { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 3 },
      { x: 5, y: 6, arrival_radius_m: 0 },
    ]);

    sendNow(context);
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).not.toBeNull(); });
    const dialogText = document.querySelector("[role=dialog]")?.textContent ?? "";
    expect(dialogText).toContain("1 番目: 待つ 5 秒");
    expect(dialogText).toContain("2 番目: 一時停止");
    expect(dialogText).toContain("最後の点（3 番目）の「通過」は、lightnav では「止まる」として動きます");
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });

    const decoded = createCdrDecoder(bridgeSendGoalRequestSchema)(sentGoals[0] ?? new Uint8Array()) as { waypoints: { arrival_action: number; wait_s: number }[] };
    expect(decoded.waypoints.map((point) => [point.arrival_action, point.wait_s])).toEqual([[2, 5], [3, 0], [0, 0]]);
  });

  it("行動のある点がなく、最後が通過でも、読み替えの旨だけは出す（従来の動きなので注意は出さない）", async () => {
    const context = createContext();
    mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0 }]);

    sendNow(context);
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).not.toBeNull(); });

    expect(document.querySelector("[role=dialog]")?.textContent).toContain("「止まる」として動きます");
    document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
  });
});

describe("mission の状態の表示", () => {
  it("feedback の state の ALIGNING をパネルに出す", () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    context.topicStore.put(`${actionRoot}/feedback`, { state: "ALIGNING", current_waypoint_index: 0, distance_to_waypoint_m: 0, is_blocked: false }, 0n);

    expect(container.textContent).toContain("状態: ALIGNING（到着した点で向きを合わせています）");
  });

  it("feedback の state の WAITING・PAUSED をパネルに出す", () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    context.topicStore.put(`${actionRoot}/feedback`, { state: "WAITING", current_waypoint_index: 1, distance_to_waypoint_m: 0, is_blocked: false }, 0n);

    expect(container.textContent).toContain("状態: WAITING（到着した点で待機中）");
    context.topicStore.put(`${actionRoot}/feedback`, { state: "PAUSED", current_waypoint_index: 2, distance_to_waypoint_m: 1, is_blocked: false }, 1n);
    expect(container.textContent).toContain("状態: PAUSED（一時停止中）");
  });
});
