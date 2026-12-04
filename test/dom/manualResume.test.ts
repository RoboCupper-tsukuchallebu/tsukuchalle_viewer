// @vitest-environment happy-dom
// 手動区間（MANUAL）から自動に戻すボタン（lightweight-nav-stack Issue #108、PR #135 の /lightnav/mission/resume_manual）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { createCdrEncoder } from "../../src/decoding/channelDecoder.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { actionRoot } from "../../src/control/missionClient.ts";
import { createManualResumeControl, resumeManualServiceName } from "../../src/control/manualResume.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountPanel } from "../../src/panels/waypoints/index.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";

const feedbackTopic = `${actionRoot}/feedback`;
// foxglove_bridge が std_srvs/srv/Trigger に広告するスキーマ（要求は欄が無い）。
const triggerRequestSchema = "";
const triggerResponseSchema = "bool success\nstring message";
const resumeManualServiceId = 7;
const pauseServiceId = 8;

function createContext(): PanelContext {
  const connections = createViewerConnections({
    viewingUrl: "ws://viewer.example/ws",
    writingUrl: "ws://viewer.example/ws-control",
    isViewingUrlOverridden: false,
  });
  const topicStore = new TopicStore();
  return {
    connections,
    topicStore,
    diagnosticsStore: new DiagnosticsStore(),
    channelBinding: bindClientToTopicStore(connections.viewing, topicStore),
    writeGate: new WriteGate(),
  };
}

function triggerResponse(success: boolean, message: string): Uint8Array {
  return createCdrEncoder(triggerResponseSchema)({ success, message });
}

/** 書き込み接続を、resume_manual と pause の Trigger を広告して、決まった応答を返すものにする。 */
function mockTriggerBridge(context: PanelContext, response: Uint8Array) {
  const writing = context.connections.writing;
  if (!writing) throw new Error("writing missing");
  vi.spyOn(writing, "state", "get").mockReturnValue("connected");
  const description = (schema: string) => ({ encoding: "cdr", schemaName: "test", schema });
  vi.spyOn(writing, "services", "get").mockReturnValue(new Map([
    [resumeManualServiceId, { id: resumeManualServiceId, name: resumeManualServiceName, type: "std_srvs/srv/Trigger", request: description(triggerRequestSchema), response: description(triggerResponseSchema) }],
    [pauseServiceId, { id: pauseServiceId, name: "/lightnav/mission/pause", type: "std_srvs/srv/Trigger", request: description(triggerRequestSchema), response: description(triggerResponseSchema) }],
  ]));
  return vi.spyOn(writing, "callService").mockResolvedValue({ encoding: "cdr", payload: response });
}

function putState(context: PanelContext, state: string): void {
  context.topicStore.put(feedbackTopic, { state, current_waypoint_index: 2, distance_to_waypoint_m: 3, is_blocked: false }, 0n);
}

const button = () => document.querySelector<HTMLButtonElement>('[data-control="resume-manual"]');
const resultText = () => document.querySelector('[data-role="resume-manual-result"]')?.textContent ?? "";
const confirmButton = () => document.querySelector<HTMLButtonElement>('[data-role="confirm"]');
const cancelButton = () => document.querySelector<HTMLButtonElement>('[data-role="cancel"]');

let dispose: (() => void) | undefined;

beforeEach(() => {
  document.body.replaceChildren();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
});

function mount(context: PanelContext): void {
  const control = createManualResumeControl(context);
  document.body.append(control.element);
  dispose = () => { control.dispose(); };
}

describe("手動区間から自動に戻るボタン", () => {
  it("MANUAL のときだけ見え、ほかの状態と feedback が無いときは隠れる", () => {
    // Arrange
    const context = createContext();
    mount(context);

    // Act / Assert
    expect(button()?.hidden, "feedback が無い").toBe(true);
    putState(context, "MANUAL");
    expect(button()?.hidden).toBe(false);
    expect(button()?.textContent).toBe("手動区間から自動に戻る");
    for (const state of ["FOLLOWING", "PAUSED", "PLANNING", "IDLE", "WAITING"]) {
      putState(context, state);
      expect(button()?.hidden, state).toBe(true);
    }
  });

  it("作る前に届いていた MANUAL の feedback でも見える", () => {
    const context = createContext();
    putState(context, "MANUAL");

    mount(context);

    expect(button()?.hidden).toBe(false);
  });

  it("書き込みのスイッチが無効か、書き込み接続が無ければ押せない", () => {
    // Arrange
    const context = createContext();
    mockTriggerBridge(context, triggerResponse(true, ""));
    mount(context);
    putState(context, "MANUAL");

    // Assert: スイッチが無効
    expect(button()?.disabled).toBe(true);
    // Act: スイッチを有効にする
    context.writeGate.enable();
    expect(button()?.disabled).toBe(false);
  });

  it("書き込み接続が null なら押せない", () => {
    const context = createContext();
    context.connections.writing = null;
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    expect(button()?.disabled).toBe(true);
  });

  it("確認の画面で取り消すと、サービスを呼ばない", async () => {
    // Arrange
    const context = createContext();
    const call = mockTriggerBridge(context, triggerResponse(true, ""));
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    // Act
    button()?.click();
    await vi.waitFor(() => { expect(cancelButton()).not.toBeNull(); });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("ロボットが次の点へ自分で走り出します");
    cancelButton()?.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Assert
    expect(call).not.toHaveBeenCalled();
  });

  it("確認すると、書き込み接続で resume_manual を pause と同じ Trigger の CDR で呼び、受け付けを出す", async () => {
    // Arrange
    const context = createContext();
    const call = mockTriggerBridge(context, triggerResponse(true, "手動区間を抜けて 3 番目へ"));
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    // Act
    button()?.click();
    confirmButton()?.click();

    // Assert
    const expectedRequest = createCdrEncoder(triggerRequestSchema)({});
    await vi.waitFor(() => { expect(call).toHaveBeenCalledWith(resumeManualServiceId, expectedRequest); });
    await vi.waitFor(() => { expect(resultText()).toBe("自動に戻しました: 手動区間を抜けて 3 番目へ"); });
  });

  it("mission が断ったら、理由を出す", async () => {
    const context = createContext();
    mockTriggerBridge(context, triggerResponse(false, "自己位置が LOST"));
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    button()?.click();
    confirmButton()?.click();

    await vi.waitFor(() => { expect(resultText()).toBe("自動に戻せません: 自己位置が LOST"); });
  });

  it("サービスが広告されていなければ、送らずに理由を出す", async () => {
    const context = createContext();
    const call = mockTriggerBridge(context, triggerResponse(true, ""));
    const writing = context.connections.writing;
    if (!writing) throw new Error("writing missing");
    vi.spyOn(writing, "services", "get").mockReturnValue(new Map());
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    button()?.click();
    confirmButton()?.click();

    await vi.waitFor(() => { expect(resultText()).toContain(`サービスまたは型がありません: ${resumeManualServiceName}`); });
    expect(call).not.toHaveBeenCalled();
  });

  it("確認の間に MANUAL を抜けたら、送らない", async () => {
    const context = createContext();
    const call = mockTriggerBridge(context, triggerResponse(true, ""));
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    button()?.click();
    putState(context, "PLANNING");
    confirmButton()?.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(call).not.toHaveBeenCalled();
  });

  it("確認の間に書き込みのスイッチを切ったら、送らない", async () => {
    const context = createContext();
    const call = mockTriggerBridge(context, triggerResponse(true, ""));
    context.writeGate.enable();
    mount(context);
    putState(context, "MANUAL");

    button()?.click();
    context.writeGate.disable();
    confirmButton()?.click();
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    expect(call).not.toHaveBeenCalled();
  });
});

describe("Waypoints パネル", () => {
  it("feedback の近くに、手動区間から自動に戻るボタンを置き、MANUAL の説明を出す", () => {
    const context = createContext();
    const container = document.createElement("div");
    document.body.append(container);
    dispose = mountPanel(container, context);

    putState(context, "MANUAL");

    expect(container.querySelector<HTMLButtonElement>('[data-control="resume-manual"]')?.hidden).toBe(false);
    expect(container.textContent).toContain("MANUAL（手動区間。パッドの X で自動に戻ります）");
  });
});

describe("上部バーの一時停止のボタン", () => {
  it("PAUSED から MANUAL に入ったら「再開」ではなく「一時停止」に戻す（再開で手動区間を抜けないように）", async () => {
    // Arrange
    const { startMissionControls } = await import("../../src/control/mission.ts");
    const { createTopBar } = await import("../../src/layout/topBar.ts");
    const context = createContext();
    const topBar = createTopBar({ connections: context.connections, writeGate: context.writeGate });
    document.body.append(topBar.element);
    startMissionControls({ topBar, connections: context.connections, writeGate: context.writeGate, topicStore: context.topicStore });
    const pauseButton = () => topBar.element.querySelector<HTMLButtonElement>('[data-control="pause"]');
    putState(context, "PAUSED");
    expect(pauseButton()?.textContent).toBe("再開");

    // Act
    putState(context, "MANUAL");

    // Assert
    expect(pauseButton()?.textContent).toBe("一時停止");
    topBar.dispose();
  });
});
