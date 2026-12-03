// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { topicNames } from "../../src/config.ts";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountPanel } from "../../src/panels/waypoints/index.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { waypointStore } from "../../src/store/waypointStore.ts";

const importButtonText = "ゲームパッドの点を取り込む";
const header = (frameId: string) => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: frameId });
function pathOf(positions: readonly (readonly [number, number])[], frameId = "map") {
  return {
    header: header(frameId),
    poses: positions.map(([x, y]) => ({ header: header(frameId), pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } })),
  };
}

function createContext(): PanelContext {
  const connections = createViewerConnections({ viewingUrl: "ws://viewer.example/ws", writingUrl: "ws://viewer.example/ws-control", isViewingUrlOverridden: false });
  const topicStore = new TopicStore();
  return { connections, topicStore, diagnosticsStore: new DiagnosticsStore(), channelBinding: bindClientToTopicStore(connections.viewing, topicStore), writeGate: new WriteGate() };
}

function importButton(container: HTMLElement): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === importButtonText);
  if (!button) throw new Error("取り込みボタンがありません");
  return button;
}
const reasonText = (container: HTMLElement) => container.querySelector('[data-role="gamepad-import-reason"]')?.textContent ?? "";
const confirmDialog = () => document.querySelector('[role="dialog"]');
const clickDialog = (role: "confirm" | "cancel") => { document.querySelector<HTMLButtonElement>(`[data-role="${role}"]`)?.click(); };

let container: HTMLElement;
let dispose: (() => void) | undefined;
beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  waypointStore.replaceAll([]);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  waypointStore.replaceAll([]);
  vi.restoreAllMocks();
});

describe("ゲームパッドの点を取り込む", () => {
  it("まだ受け取っていないときは押せず、理由を出す", () => {
    dispose = mountPanel(container, createContext());

    expect(importButton(container).disabled).toBe(true);
    expect(reasonText(container)).toContain("まだ受け取っていません");
  });

  it("0 点の Path を受け取ったときは押せず、理由を出す", () => {
    const context = createContext();
    dispose = mountPanel(container, context);

    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([]), 0n);

    expect(importButton(container).disabled).toBe(true);
    expect(reasonText(container)).toContain("0 個");
  });

  it("frame が map でない Path は取り込まず、理由を出す", () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);

    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]], "odom"), 0n);
    importButton(container).click();

    expect(waypointStore.get()).toEqual([{ x: 9, y: 9, arrival_radius_m: 0 }]);
    expect(confirmDialog()).toBeNull();
    expect(reasonText(container)).toContain("odom");
  });

  it("一覧が空なら、確認なしで、順番どおり・到達半径 0 で置き換える", () => {
    const context = createContext();
    dispose = mountPanel(container, context);

    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2], [3, 4], [5, 6]]), 0n);
    expect(importButton(container).disabled).toBe(false);
    importButton(container).click();

    expect(confirmDialog()).toBeNull();
    expect(waypointStore.get()).toEqual([
      { x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0 }, { x: 5, y: 6, arrival_radius_m: 0 },
    ]);
    expect(container.querySelectorAll("li")).toHaveLength(3);
  });

  it("一覧に点があるときは確認を出し、取り消すと一覧は変わらない", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);

    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    expect(confirmDialog()?.textContent).toContain("置き換え");
    clickDialog("cancel");
    await vi.waitFor(() => { expect(confirmDialog()).toBeNull(); });

    expect(waypointStore.get()).toEqual([{ x: 9, y: 9, arrival_radius_m: 0 }]);
  });

  it("一覧に点があるとき、確認で承認すると置き換える", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);
    waypointStore.radius(0, 2);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2], [3, 4]]), 0n);

    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    clickDialog("confirm");

    await vi.waitFor(() => { expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0 }]); });
  });

  it("取り込みでは、書き込み用の接続に何も送らず、自動で送信もしない", () => {
    const context = createContext();
    const writing = context.connections.writing;
    if (!writing) throw new Error("writing missing");
    const writingCall = vi.spyOn(writing, "callService");
    const writingSubscribe = vi.spyOn(writing, "subscribeToTopic");
    const writingParameters = vi.spyOn(writing, "setParameters");
    dispose = mountPanel(container, context);

    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    importButton(container).click();

    expect(waypointStore.get()).toHaveLength(1);
    expect(writingCall).not.toHaveBeenCalled();
    expect(writingSubscribe).not.toHaveBeenCalled();
    expect(writingParameters).not.toHaveBeenCalled();
    expect(writing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(false);
  });

  it("取り込んだ後も、一覧は数値で直せて、送信は人が押すまで始まらない", () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);

    importButton(container).click();
    const input = container.querySelector<HTMLInputElement>('input[data-coordinate="x"]');
    if (!input) throw new Error("x の入力欄がありません");
    input.value = "7";
    input.dispatchEvent(new Event("change", { bubbles: true }));

    expect(waypointStore.get()).toEqual([{ x: 7, y: 2, arrival_radius_m: 0 }]);
    expect(container.textContent).not.toContain("goal を受理");
  });

  it("mapping 中の点は最適化前でずれることがある、という注意書きを出す", () => {
    dispose = mountPanel(container, createContext());

    expect(container.textContent).toContain("mapping");
    expect(container.textContent).toContain("refine_waypoints");
  });
});

describe("ゲームパッドの waypoint の購読（閲覧用の接続、参照カウント）", () => {
  it("開くと閲覧用の接続で購読し、閉じると手放す", () => {
    const context = createContext();
    const viewing = context.connections.viewing;
    expect(viewing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(false);

    dispose = mountPanel(container, context);
    expect(viewing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(true);
    dispose();
    dispose = undefined;

    expect(viewing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(false);
  });

  it("3D パネルも購読していても、Waypoints パネルを閉じて 3D の購読は切れない", () => {
    const context = createContext();
    const viewing = context.connections.viewing;
    const releaseThreeDimensional = viewing.subscribeToTopic(topicNames.gamepadWaypoints);
    dispose = mountPanel(container, context);

    dispose();
    dispose = undefined;

    expect(viewing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(true);
    releaseThreeDimensional();
    expect(viewing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(false);
  });

  it("3D パネルが先に手放しても、Waypoints パネルが開いている間は購読が続く", () => {
    const context = createContext();
    const viewing = context.connections.viewing;
    const releaseThreeDimensional = viewing.subscribeToTopic(topicNames.gamepadWaypoints);
    dispose = mountPanel(container, context);

    releaseThreeDimensional();

    expect(viewing.isSubscribedToTopic(topicNames.gamepadWaypoints)).toBe(true);
  });

  it("誰も購読していなかったときは、ストアに残っている古い値を使わない（購読後に届いた値だけ使う）", () => {
    const context = createContext();
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);

    dispose = mountPanel(container, context);

    expect(importButton(container).disabled).toBe(true);
    expect(reasonText(container)).toContain("まだ受け取っていません");
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[3, 4]]), 0n);
    expect(importButton(container).disabled).toBe(false);
  });

  it("3D パネルが既に購読中なら、最後に届いた値をそのまま使える（再購読しても最後の 1 通は届かないため）", () => {
    const context = createContext();
    const releaseThreeDimensional = context.connections.viewing.subscribeToTopic(topicNames.gamepadWaypoints);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);

    dispose = mountPanel(container, context);

    expect(importButton(container).disabled).toBe(false);
    releaseThreeDimensional();
  });
});
