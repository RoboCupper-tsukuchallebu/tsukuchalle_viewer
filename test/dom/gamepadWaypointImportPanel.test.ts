// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { topicNames } from "../../src/config.ts";
import { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import { acquireGamepadWaypointSource } from "../../src/control/gamepadWaypointSource.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountPanel } from "../../src/panels/waypoints/index.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { waypointStore } from "../../src/store/waypointStore.ts";
import { ChannelAnnouncingClient, pathChannel } from "../support/channelAnnouncingClient.ts";

const importButtonText = "ゲームパッドの点を取り込む";
const header = (frameId: string) => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: frameId });
function pathOf(positions: readonly (readonly [number, number])[], frameId = "map") {
  return {
    header: header(frameId),
    poses: positions.map(([x, y]) => ({ header: header(frameId), pose: { position: { x, y, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } })),
  };
}

type TestContext = PanelContext & { connections: { viewing: ChannelAnnouncingClient; writing: FoxgloveClient } };

function createContext(): TestContext {
  const viewing = new ChannelAnnouncingClient();
  const connections = { viewing, writing: new FoxgloveClient({ url: "ws://viewer.example/ws-control" }) };
  const topicStore = new TopicStore();
  return { connections, topicStore, diagnosticsStore: new DiagnosticsStore(), channelBinding: bindClientToTopicStore(viewing, topicStore), writeGate: new WriteGate() };
}

function importButton(container: HTMLElement): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === importButtonText);
  if (!button) throw new Error("取り込みボタンがありません");
  return button;
}
const receivedText = (container: HTMLElement) => container.querySelector('[data-role="gamepad-import-received"]')?.textContent ?? "";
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

describe("ゲームパッドの点の読み込み方（Issue #45）", () => {
  const chooseMode = (mode: "append" | "prepend") => {
    const select = container.querySelector<HTMLSelectElement>('[data-role="import-mode"]');
    if (!select) throw new Error("読み込み方の欄がありません");
    select.value = mode;
    select.dispatchEvent(new Event("change"));
  };

  it("後ろに足す: 確認画面につなぎ目の距離を出し、承認すると今の点の後ろに足す（今の点の行動は保つ）", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 0, y: 0, arrival_radius_m: 1, arrival_action: 1 }]);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[3, 4], [5, 4]]), 0n);
    chooseMode("append");

    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    expect(confirmDialog()?.textContent).toContain("1 番目と 2 番目の距離: 5.00 m");
    expect(confirmDialog()?.textContent).not.toMatch(/離れています/);
    clickDialog("confirm");

    await vi.waitFor(() => { expect(waypointStore.get()).toEqual([
      { x: 0, y: 0, arrival_radius_m: 1, arrival_action: 1 }, { x: 3, y: 4, arrival_radius_m: 0 }, { x: 5, y: 4, arrival_radius_m: 0 },
    ]); });
  });

  it("前に足す: 承認すると先頭に足す", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    chooseMode("prepend");

    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    expect(confirmDialog()?.textContent).toContain("前に");
    clickDialog("confirm");

    await vi.waitFor(() => { expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 9, y: 9, arrival_radius_m: 0 }]); });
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

  it("3D パネルが既に購読中でも、ストアの古い値は使わない（3D が先に mount するので、いつもこの状態）", () => {
    const context = createContext();
    const threeDimensional = acquireGamepadWaypointSource(context.connections.viewing, context.topicStore);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    threeDimensional.release();
    const threeDimensionalAgain = acquireGamepadWaypointSource(context.connections.viewing, context.topicStore);

    dispose = mountPanel(container, context);

    expect(importButton(container).disabled).toBe(true);
    threeDimensionalAgain.release();
  });
});

describe("タブの再訪・サービスの停止", () => {
  it("タブを開き直す（unmount → mount、再送なし）と、前回の点は取り込めない。再送が届けば取り込める", () => {
    const context = createContext();
    const threeDimensional = acquireGamepadWaypointSource(context.connections.viewing, context.topicStore);
    dispose = mountPanel(container, context);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    expect(importButton(container).disabled).toBe(false);

    dispose();
    threeDimensional.release();
    container.replaceChildren();
    const threeDimensionalAgain = acquireGamepadWaypointSource(context.connections.viewing, context.topicStore);
    dispose = mountPanel(container, context);

    expect(importButton(container).disabled).toBe(true);
    expect(reasonText(container)).toContain("まだ受け取っていません");
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[5, 6]]), 0n);
    expect(importButton(container).disabled).toBe(false);
    threeDimensionalAgain.release();
  });

  it("サービスが止まる（unadvertise）と押せなくなり、理由を出す。再 advertise と再送で戻る", () => {
    const context = createContext();
    context.connections.viewing.announceChannels([pathChannel(5)]);
    dispose = mountPanel(container, context);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    expect(importButton(container).disabled).toBe(false);

    context.connections.viewing.announceChannels([]);
    expect(importButton(container).disabled).toBe(true);
    expect(reasonText(container)).toContain("サービスが止まっています");
    expect(receivedText(container)).toBe("");

    context.connections.viewing.announceChannels([pathChannel(5)]);
    expect(importButton(container).disabled).toBe(true);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[7, 8]]), 0n);
    expect(importButton(container).disabled).toBe(false);
  });

  it("確認を待っている間にサービスが止まったときは、取り込まない", async () => {
    const context = createContext();
    context.connections.viewing.announceChannels([pathChannel(5)]);
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });

    context.connections.viewing.announceChannels([]);
    clickDialog("confirm");
    await vi.waitFor(() => { expect(confirmDialog()).toBeNull(); });

    expect(waypointStore.get()).toEqual([{ x: 9, y: 9, arrival_radius_m: 0 }]);
    expect(reasonText(container)).toContain("取り込みませんでした");
  });

  it("確認を待っている間に点が変わったときは、確認した内容と違うので取り込まない", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });

    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[3, 4], [5, 6]]), 0n);
    clickDialog("confirm");
    await vi.waitFor(() => { expect(confirmDialog()).toBeNull(); });

    expect(waypointStore.get()).toEqual([{ x: 9, y: 9, arrival_radius_m: 0 }]);
    expect(reasonText(container)).toContain("取り込みませんでした");
  });

  it("確認を待っている間に一覧が変わったときは、確認した内容と違うので取り込まない", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.add(9, 9);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });

    waypointStore.add(8, 8);
    clickDialog("confirm");
    await vi.waitFor(() => { expect(reasonText(container)).toContain("確認している間に一覧が変わったため、取り込みませんでした。"); });

    expect(waypointStore.get()).toEqual([{ x: 9, y: 9, arrival_radius_m: 0 }, { x: 8, y: 8, arrival_radius_m: 0 }]);
  });

  it("確認を待っている間に走り始める点だけが変わったときも、取り込まない", async () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    waypointStore.replaceAll([{ x: 9, y: 9, arrival_radius_m: 0 }, { x: 8, y: 8, arrival_radius_m: 0 }]);
    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2]]), 0n);
    importButton(container).click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });

    waypointStore.setStartIndex(1);
    clickDialog("confirm");
    await vi.waitFor(() => { expect(reasonText(container)).toContain("確認している間に一覧が変わったため"); });

    expect(waypointStore.get()).toHaveLength(2);
    expect(waypointStore.startIndex()).toBe(1);
  });
});

describe("受信の表示", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  it("「n 点・○秒前に受信」を出し、時間が経つと秒が進む", () => {
    const context = createContext();
    dispose = mountPanel(container, context);
    expect(receivedText(container)).toBe("");

    context.topicStore.put(topicNames.gamepadWaypoints, pathOf([[1, 2], [3, 4]]), 0n);
    expect(receivedText(container)).toBe("2 点・0 秒前に受信");
    vi.advanceTimersByTime(5_000);

    expect(receivedText(container)).toBe("2 点・5 秒前に受信");
  });
});
