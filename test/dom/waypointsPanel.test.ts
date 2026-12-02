// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { actionRoot } from "../../src/control/missionClient.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountPanel } from "../../src/panels/waypoints/index.ts";
import { getDragHandles } from "../../src/panels/3d/viewApi.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { waypointStore } from "../../src/store/waypointStore.ts";
import { bridgeGetResultRequestSchema, bridgeGetResultResponseSchema, bridgeSendGoalRequestSchema, bridgeSendGoalResponseSchema } from "../fixtures/bridgeMissionSchemas.ts";
import { resultResponse } from "../fixtures/missionCdr.ts";

const unsentNoticeSelector = '[data-role="unsent-notice"]';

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

function coordinateInput(container: HTMLElement, rowIndex: number, name: "x" | "y"): HTMLInputElement {
  const input = container.querySelectorAll("li")[rowIndex]?.querySelector<HTMLInputElement>(`input[data-coordinate="${name}"]`);
  if (!input) throw new Error(`${rowIndex} 行目の ${name} の入力欄がありません`);
  return input;
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

let container: HTMLElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  while (waypointStore.get().length > 0) waypointStore.remove(0);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  while (waypointStore.get().length > 0) waypointStore.remove(0);
  vi.restoreAllMocks();
});

describe("一覧の x・y の編集", () => {
  it("x・y を数値で直すと、store の位置が変わり、到達半径は変わらない", () => {
    // Arrange
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    waypointStore.radius(0, 0.7);

    // Act
    typeInto(coordinateInput(container, 0, "x"), "3.5");
    typeInto(coordinateInput(container, 0, "y"), "-4.25");

    // Assert
    expect(waypointStore.get()).toEqual([{ x: 3.5, y: -4.25, arrival_radius_m: 0.7 }]);
    expect(coordinateInput(container, 0, "x").value).toBe("3.50");
    expect(coordinateInput(container, 0, "y").value).toBe("-4.25");
  });

  it("数でない入力は受け付けず、元の値に戻す", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    const input = coordinateInput(container, 0, "x");

    typeInto(input, "");

    expect(waypointStore.get()[0]).toMatchObject({ x: 1, y: 2 });
    expect(input.value).toBe("1.00");
  });
});

describe("3D のドラッグの窓口", () => {
  it("ドラッグ中は保存せず、離した時点で store と一覧の数値が変わる", () => {
    // Arrange
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    waypointStore.add(5, 6);
    const owner = getDragHandles();
    if (!owner) throw new Error("窓口が登録されていません");

    // Act・Assert
    expect(owner.handles().map(({ x, y }) => [x, y])).toEqual([[1, 2], [5, 6]]);
    owner.onPreview(1, { x: 7, y: 8 });
    expect(waypointStore.get()[1]).toMatchObject({ x: 5, y: 6 });
    expect(coordinateInput(container, 1, "x").value).toBe("5.00");
    owner.onCommit(1, { x: 7, y: 8 });
    expect(waypointStore.get()).toMatchObject([{ x: 1, y: 2 }, { x: 7, y: 8 }]);
    expect(coordinateInput(container, 1, "x").value).toBe("7.00");
    expect(coordinateInput(container, 1, "y").value).toBe("8.00");
  });

  it("取り消しでは store を変えない。書き込みスイッチが無効でも動かせる", () => {
    const context = createContext();
    expect(context.writeGate.isEnabled).toBe(false);
    dispose = mountPanel(container, context);
    waypointStore.add(1, 2);
    const owner = getDragHandles();

    owner?.onPreview(0, { x: 9, y: 9 });
    owner?.onCancel(0);
    expect(waypointStore.get()[0]).toMatchObject({ x: 1, y: 2 });
    owner?.onCommit(0, { x: 4, y: 4 });
    expect(waypointStore.get()[0]).toMatchObject({ x: 4, y: 4 });
  });

  it("消された点の番号が来ても何も起きない", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    getDragHandles()?.onCommit(3, { x: 4, y: 4 });
    expect(waypointStore.get()).toHaveLength(1);
  });

  it("パネルを片付けたら窓口を外す", () => {
    dispose = mountPanel(container, createContext());
    expect(getDragHandles()).toBeDefined();
    dispose();
    dispose = undefined;
    expect(getDragHandles()).toBeUndefined();
  });
});

describe("送信済みの mission への反映の注意", () => {
  function mockAcceptingBridge(context: PanelContext): void {
    const writing = context.connections.writing;
    if (!writing) throw new Error("writing missing");
    vi.spyOn(writing, "state", "get").mockReturnValue("connected");
    const description = (schema: string) => ({ encoding: "cdr", schemaName: "test", schema });
    // accepted = true、stamp = 0。
    const acceptedResponse = new Uint8Array([0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    vi.spyOn(writing, "services", "get").mockReturnValue(new Map([
      [1, { id: 1, name: `${actionRoot}/send_goal`, type: "goal", request: description(bridgeSendGoalRequestSchema), response: description(bridgeSendGoalResponseSchema) }],
      [2, { id: 2, name: `${actionRoot}/get_result`, type: "result", request: description(bridgeGetResultRequestSchema), response: description(bridgeGetResultResponseSchema) }],
    ]));
    vi.spyOn(writing, "callService").mockImplementation((id) => Promise.resolve({ encoding: "cdr", payload: id === 1 ? acceptedResponse : resultResponse }));
  }

  it("送る前は出さず、受理されたあとに動かすと出し、送り直すと消える", async () => {
    // Arrange
    const context = createContext();
    mockAcceptingBridge(context);
    dispose = mountPanel(container, context);
    waypointStore.add(1, 2);
    const notice = container.querySelector(unsentNoticeSelector);
    expect(notice?.textContent).toBe("");
    const owner = getDragHandles();
    owner?.onCommit(0, { x: 1.5, y: 2 });
    expect(notice?.textContent, "まだ送っていないので出さない").toBe("");

    // Act: 送信（確認画面で承認）
    context.writeGate.enable();
    [...container.querySelectorAll("button")].find((button) => button.textContent === "mission に送信")?.click();
    document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
    await vi.waitFor(() => { expect(container.textContent).toContain("メッセージ: fail"); });

    // Assert: 送った直後は一致している
    expect(notice?.textContent).toBe("");
    owner?.onCommit(0, { x: 3, y: 4 });
    expect(notice?.textContent).toContain("送信済みの mission には反映されていません");
    typeInto(coordinateInput(container, 0, "x"), "1.5");
    typeInto(coordinateInput(container, 0, "y"), "2");
    expect(notice?.textContent, "送ったときの位置に戻せば注意は要らない").toBe("");
  });
});
