// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { actionRoot } from "../../src/control/missionClient.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { createCdrDecoder } from "../../src/decoding/channelDecoder.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { bridgeGetResultRequestSchema, bridgeGetResultResponseSchema, bridgeSendGoalRequestSchema, bridgeSendGoalResponseSchema } from "../fixtures/bridgeMissionSchemas.ts";
import { resultResponse } from "../fixtures/missionCdr.ts";

function createContext(): PanelContext {
  const connections = createViewerConnections({ viewingUrl: "ws://viewer.example/ws", writingUrl: "ws://viewer.example/ws-control", isViewingUrlOverridden: false });
  const topicStore = new TopicStore();
  return { connections, topicStore, diagnosticsStore: new DiagnosticsStore(), channelBinding: bindClientToTopicStore(connections.viewing, topicStore), writeGate: new WriteGate() };
}

/** 受理する偽の bridge。send_goal の payload を残す。 */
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

/** モジュールの状態（前回送った内容・一覧）を試験ごとに新しくするため、毎回読み込み直す。 */
async function loadFreshModules() {
  vi.resetModules();
  const { mountPanel } = await import("../../src/panels/waypoints/index.ts");
  const { waypointStore } = await import("../../src/store/waypointStore.ts");
  const { registerRobotPoseProvider } = await import("../../src/panels/3d/viewApi.ts");
  return { mountPanel, waypointStore, registerRobotPoseProvider };
}

function startSelect(container: HTMLElement): HTMLSelectElement {
  const select = container.querySelector<HTMLSelectElement>('[data-role="start-waypoint"]');
  if (!select) throw new Error("走り始める点の欄がありません");
  return select;
}

function chooseStart(container: HTMLElement, index: number | "auto"): void {
  const select = startSelect(container);
  select.value = String(index);
  select.dispatchEvent(new Event("change"));
}

async function openSendConfirmation(container: HTMLElement): Promise<string> {
  [...container.querySelectorAll("button")].find((button) => button.textContent === "mission に送信")?.click();
  await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).not.toBeNull(); });
  return document.querySelector("[role=dialog]")?.textContent ?? "";
}

const decodeGoal = (payload: Uint8Array | undefined) =>
  createCdrDecoder(bridgeSendGoalRequestSchema)(payload ?? new Uint8Array()) as { waypoints: unknown[]; start_index: number };

let container: HTMLElement;
let dispose: (() => void) | undefined;
beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
});

describe("Waypoints パネルの「この番号の点から走る」", () => {
  it("一覧が空なら選べず、点を置くと「自動」が選ばれている", async () => {
    const { mountPanel, waypointStore } = await loadFreshModules();
    dispose = mountPanel(container, createContext());

    expect(startSelect(container).disabled).toBe(true);
    waypointStore.add(0, 0);
    waypointStore.add(1, 0);

    expect(startSelect(container).disabled).toBe(false);
    expect(startSelect(container).value).toBe("auto");
    expect([...startSelect(container).options].map((option) => option.textContent)).toEqual(["自動（通過した点を飛ばす）", "1 番目（最初から）", "2 番目（1 点を飛ばす）"]);
  });

  it("3 番目を選んで送ると、確認画面に開始の番号と飛ばす点の数が出て、start_index = 2 で全点を送る", async () => {
    const { mountPanel, waypointStore } = await loadFreshModules();
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0 }, { x: 2, y: 0, arrival_radius_m: 0 }, { x: 3, y: 0, arrival_radius_m: 0 }]);
    context.writeGate.enable();

    chooseStart(container, 2);
    const dialogText = await openSendConfirmation(container);

    expect(dialogText).toContain("開始: 3 番目から（1〜2 番目の 2 点を飛ばします）");
    expect(dialogText).toContain("走り始める点（3 番目）: 2.00, 0.00");
    expect(sentGoals).toEqual([]);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });
    const decoded = decodeGoal(sentGoals[0]);
    expect(decoded.start_index).toBe(2);
    expect(decoded.waypoints).toHaveLength(4);
  });

  it("既定（自動）でロボットの位置が分からなければ、確認画面にそう出て、start_index = 0 で送る", async () => {
    const { mountPanel, waypointStore } = await loadFreshModules();
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0 }]);
    context.writeGate.enable();

    const dialogText = await openSendConfirmation(container);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });

    expect(dialogText).toContain("開始: 1 番目から（飛ばす点なし）");
    expect(dialogText).toContain("開始の決め方: 自動。ロボットの位置が分からないため、1 番目から走ります（3D パネルが開かれていません）");
    expect(dialogText).toContain("通過した点を飛ばせません");
    expect(decodeGoal(sentGoals[0]).start_index).toBe(0);
  });

  it("既定（自動）では、ロボットが通り過ぎた点を飛ばして送り、確認画面に自動で選んだ番号と理由が出る。送ったあとも未送信の注意は出ない", async () => {
    const { mountPanel, waypointStore, registerRobotPoseProvider } = await loadFreshModules();
    const releasePose = registerRobotPoseProvider(() => ({ isAvailable: true, x: 2.3, y: -0.4, z: 0, yawRadians: 0 }));
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 2, y: 0, arrival_radius_m: 0 }, { x: 4, y: 0, arrival_radius_m: 0 }, { x: 6, y: 0, arrival_radius_m: 0 }]);
    context.writeGate.enable();

    const dialogText = await openSendConfirmation(container);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).toBeNull(); });
    releasePose();

    expect(dialogText).toContain("開始: 3 番目から（1〜2 番目の 2 点を飛ばします）");
    expect(dialogText).toContain("開始の決め方: 自動。ロボットに最も近い点は 2 番目（0.50 m）で、次の点へ向かう向きにもう通り過ぎているため、3 番目から走ります");
    expect(decodeGoal(sentGoals[0]).start_index).toBe(2);
    expect(waypointStore.isStartChosen()).toBe(false);
    expect(startSelect(container).value).toBe("auto");
    expect(container.querySelector('[data-role="unsent-notice"]')?.textContent).toBe("");
  });

  it("自動の状態から 1 番目を選び直せ、手で選んだ番号として通過した点を飛ばさずに送る。「自動」に戻すこともできる", async () => {
    const { mountPanel, waypointStore, registerRobotPoseProvider } = await loadFreshModules();
    const releasePose = registerRobotPoseProvider(() => ({ isAvailable: true, x: 2.3, y: -0.4, z: 0, yawRadians: 0 }));
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 2, y: 0, arrival_radius_m: 0 }, { x: 4, y: 0, arrival_radius_m: 0 }]);
    context.writeGate.enable();

    chooseStart(container, 0);
    expect(waypointStore.isStartChosen()).toBe(true);
    expect(startSelect(container).value).toBe("0");
    const dialogText = await openSendConfirmation(container);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).toBeNull(); });

    expect(dialogText).toContain("開始の決め方: 手で選んだ番号");
    expect(decodeGoal(sentGoals[0]).start_index).toBe(0);

    chooseStart(container, "auto");
    releasePose();

    expect(waypointStore.isStartChosen()).toBe(false);
    expect(startSelect(container).value).toBe("auto");
    expect(container.querySelector('[data-role="unsent-notice"]')?.textContent).toContain("送信済みの mission には反映されていません");
  });

  it("確認画面で取り消すと送らない", async () => {
    const { mountPanel, waypointStore } = await loadFreshModules();
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0 }]);
    context.writeGate.enable();
    chooseStart(container, 1);

    await openSendConfirmation(container);
    document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).toBeNull(); });

    expect(sentGoals).toEqual([]);
  });

  it("送ったあとに走り始める点だけを変えると、未送信の注意が出て、確認画面に前回からの変更が出る", async () => {
    const { mountPanel, waypointStore } = await loadFreshModules();
    const context = createContext();
    const { sentGoals } = mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 1, y: 0, arrival_radius_m: 0 }, { x: 2, y: 0, arrival_radius_m: 0 }]);
    context.writeGate.enable();
    await openSendConfirmation(container);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(sentGoals).toHaveLength(1); });
    const unsentNotice = () => container.querySelector('[data-role="unsent-notice"]')?.textContent ?? "";
    await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).toBeNull(); });
    expect(unsentNotice()).toBe("");

    chooseStart(container, 1);

    expect(unsentNotice()).toContain("送信済みの mission には反映されていません");
    const dialogText = await openSendConfirmation(container);
    expect(dialogText).toContain("走り始める点の変更: 前回 1 番目 → 今回 2 番目");
    document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
  });
});
