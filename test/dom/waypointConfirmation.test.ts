// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Group } from "three";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { actionRoot } from "../../src/control/missionClient.ts";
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

function mockAcceptingBridge(context: PanelContext): void {
  const writing = context.connections.writing;
  if (!writing) throw new Error("writing missing");
  vi.spyOn(writing, "state", "get").mockReturnValue("connected");
  const description = (schema: string) => ({ encoding: "cdr", schemaName: "test", schema });
  const acceptedResponse = new Uint8Array([0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  vi.spyOn(writing, "services", "get").mockReturnValue(new Map([
    [1, { id: 1, name: `${actionRoot}/send_goal`, type: "goal", request: description(bridgeSendGoalRequestSchema), response: description(bridgeSendGoalResponseSchema) }],
    [2, { id: 2, name: `${actionRoot}/get_result`, type: "result", request: description(bridgeGetResultRequestSchema), response: description(bridgeGetResultResponseSchema) }],
  ]));
  vi.spyOn(writing, "callService").mockImplementation((id) => Promise.resolve({ encoding: "cdr", payload: id === 1 ? acceptedResponse : resultResponse }));
}

/** モジュールの状態（前回送った内容）を試験ごとに新しくするため、毎回読み込み直す。 */
async function loadFreshModules() {
  vi.resetModules();
  const { mountPanel } = await import("../../src/panels/waypoints/index.ts");
  const { waypointStore } = await import("../../src/store/waypointStore.ts");
  const viewApi = await import("../../src/panels/3d/viewApi.ts");
  return { mountPanel, waypointStore, viewApi };
}

async function sendAndConfirm(container: HTMLElement): Promise<void> {
  [...container.querySelectorAll("button")].find((button) => button.textContent === "mission に送信")?.click();
  await vi.waitFor(() => { expect(document.querySelector('[data-role="confirm"]')).not.toBeNull(); });
}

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

describe("送信の確認画面の、前回からの変更", () => {
  it("一度も送っていないときは、そう表示する", async () => {
    const { mountPanel, waypointStore } = await loadFreshModules();
    const context = createContext();
    mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.add(1, 2);
    context.writeGate.enable();

    await sendAndConfirm(container);

    expect(document.querySelector("[role=dialog]")?.textContent).toContain("前回送った内容: なし");
    document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
  });

  it("送ったあとに点を動かして送り直すと、番号と変更前→変更後が出る", async () => {
    const { mountPanel, waypointStore, viewApi } = await loadFreshModules();
    const context = createContext();
    mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.add(1, 2);
    waypointStore.add(3, 4);
    context.writeGate.enable();
    await sendAndConfirm(container);
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(container.textContent).toContain("メッセージ: fail"); });

    viewApi.getDragHandles()?.onCommit(1, { x: 3.5, y: 4.25 });
    await sendAndConfirm(container);

    const text = document.querySelector("[role=dialog]")?.textContent ?? "";
    expect(text).toContain("前回送った内容から変更: 1 件");
    expect(text).toContain("2 番目: (3.000, 4.000, 半径 0.00) → (3.500, 4.250, 半径 0.00)");
    expect(text).not.toContain("1 番目:");
    document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
  });
});

describe("点を描いた高さと当たり判定の高さ", () => {
  it("handles の高さは、描いた点の高さと同じで、ロボットの高さが変わっても描き直すまでは同じまま", async () => {
    const { mountPanel, waypointStore, viewApi } = await loadFreshModules();
    const scene = new Group();
    let robotHeight = 1.5;
    const releaseOverlays = viewApi.attachOverlays(scene);
    const releasePose = viewApi.registerRobotPoseProvider(() => ({ isAvailable: true, x: 0, y: 0, z: robotHeight, yawRadians: 0 }));
    dispose = () => { releaseOverlays(); releasePose(); };
    const unmount = mountPanel(container, createContext());
    const markerHeight = () => scene.children[0]?.children[0]?.position.z;

    waypointStore.add(1, 2);
    expect(markerHeight()).toBe(1.5);
    expect(viewApi.getDragHandles()?.handles()[0]?.height).toBe(1.5);

    robotHeight = 4;
    expect(markerHeight()).toBe(1.5);
    expect(viewApi.getDragHandles()?.handles()[0]?.height, "見えている点の高さ").toBe(1.5);

    waypointStore.add(3, 4);
    expect(markerHeight()).toBe(4);
    expect(viewApi.getDragHandles()?.handles()[0]?.height).toBe(4);
    unmount();
    expect(viewApi.getDragHandles()).toBeUndefined();
  });
});
