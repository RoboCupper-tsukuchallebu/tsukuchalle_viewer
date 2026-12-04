// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { topicNames } from "../../src/config.ts";
import { actionRoot } from "../../src/control/missionClient.ts";
import type { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import type { ServiceDescription } from "../../src/connection/protocol.ts";
import { setInitialPoseServiceName } from "../../src/control/initialPose.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { createCdrDecoder, createCdrEncoder } from "../../src/decoding/channelDecoder.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { bridgeSetInitialPoseRequestSchema, bridgeSetInitialPoseResponseSchema } from "../fixtures/bridgeSetInitialPoseSchemas.ts";

let container: HTMLElement;
let writeGate: WriteGate;
let topicStore: TopicStore;
let sentRequests: unknown[];
let respond: () => Promise<{ serviceId: number; callId: number; encoding: string; payload: Uint8Array }>;
let dispose: () => void;
// パネルの入力はモジュールの変数に残るので、試験ごとにモジュールを読み直す。
type ViewApi = typeof import("../../src/panels/3d/viewApi.ts");
let viewApi: ViewApi;
let mountPanel: typeof import("../../src/panels/initialPose/index.ts").mountPanel;

function acceptedResponse(message: string, accepted = true) {
  const payload = createCdrEncoder(bridgeSetInitialPoseResponseSchema)({ accepted, message });
  return () => Promise.resolve({ serviceId: 1, callId: 0, encoding: "cdr", payload });
}

function createContext(): PanelContext {
  const description: ServiceDescription = {
    id: 1, name: setInitialPoseServiceName, type: "",
    request: { encoding: "cdr", schemaName: "x", schemaEncoding: "ros2msg", schema: bridgeSetInitialPoseRequestSchema },
    response: { encoding: "cdr", schemaName: "y", schemaEncoding: "ros2msg", schema: bridgeSetInitialPoseResponseSchema },
  };
  const writing = {
    state: "connected",
    services: new Map([[1, description]]),
    channels: new Map(),
    subscribeToTopic: () => () => undefined,
    on: () => () => undefined,
    callService: (_serviceId: number, payload: Uint8Array) => {
      sentRequests.push(createCdrDecoder(bridgeSetInitialPoseRequestSchema)(payload));
      return respond();
    },
  } as unknown as FoxgloveClient;
  return { connections: { viewing: writing, writing }, topicStore, writeGate } as unknown as PanelContext;
}

function control(name: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-control="${name}"]`);
  if (!element) throw new Error(`要素が無い: ${name}`);
  return element;
}

function inputControl(name: string): HTMLInputElement {
  return control(name) as HTMLInputElement;
}

function buttonControl(name: string): HTMLButtonElement {
  return control(name) as HTMLButtonElement;
}

function type(name: string, value: string): void {
  const input = inputControl(name);
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

async function flush(): Promise<void> {
  for (let count = 0; count < 5; count += 1) await new Promise((resolve) => setImmediate(resolve));
}

function dialogButton(role: "confirm" | "cancel"): HTMLButtonElement {
  const button = document.body.querySelector<HTMLButtonElement>(`.confirm-dialog [data-role="${role}"]`);
  if (!button) throw new Error("確認画面が出ていない");
  return button;
}

beforeEach(async () => {
  vi.resetModules();
  viewApi = await import("../../src/panels/3d/viewApi.ts");
  ({ mountPanel } = await import("../../src/panels/initialPose/index.ts"));
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  writeGate = new WriteGate();
  topicStore = new TopicStore();
  sentRequests = [];
  respond = acceptedResponse("initialized");
  dispose = mountPanel(container, createContext());
});

afterEach(() => {
  dispose();
  viewApi.setInitialPoseMode(false);
});

describe("初期位置のパネル", () => {
  test("書き込みスイッチが無効なら、値がそろっていても送れない", () => {
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");
    type("initial-pose-z", "40");

    expect(buttonControl("initial-pose-send").disabled).toBe(true);
    expect(control("initial-pose-blockers").textContent).toContain("書き込みのスイッチがオフです");

    writeGate.enable();

    expect(buttonControl("initial-pose-send").disabled).toBe(false);
  });

  test("押せない理由が複数あるときは、ボタンの近くに全部を文字で出し、解消すると消える", () => {
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");

    const reasons = [...container.querySelectorAll('[data-control="initial-pose-blockers"] li')].map((item) => item.textContent);

    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toContain("書き込みのスイッチがオフです");
    expect(reasons[1]).toContain("z を入れてください");
    writeGate.enable();
    type("initial-pose-z", "40");
    expect(control("initial-pose-blockers").textContent).toBe("");
  });

  test("書き込み用の接続が無いときは、その理由を出す", () => {
    dispose();
    const context = createContext();
    (context.connections.writing as unknown as { state: string }).state = "disconnected";
    container.replaceChildren();
    dispose = mountPanel(container, context);
    writeGate.enable();

    expect(control("initial-pose-blockers").textContent).toContain("書き込み用の接続がありません");
    expect(buttonControl("initial-pose-send").disabled).toBe(true);
  });

  test("z が空のままなら、0 を入れずに入力を求めて送れない", () => {
    writeGate.enable();
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");

    expect(control("initial-pose-blockers").textContent).toContain("z を入れてください");
    expect(buttonControl("initial-pose-send").disabled).toBe(true);
  });

  test("確認画面に x, y, z, yaw が出て、取り消すと何も送らない", async () => {
    writeGate.enable();
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");
    type("initial-pose-z", "40.5");
    inputControl("initial-pose-yaw-specified").click();
    type("initial-pose-yaw", "90");

    buttonControl("initial-pose-send").click();
    await flush();

    const dialogText = document.body.querySelector(".confirm-dialog")?.textContent ?? "";
    expect(dialogText).toContain("x: 1.00 m / y: 2.00 m / z: 40.50 m");
    expect(dialogText).toContain("yaw: 90.0 deg");
    expect(sentRequests).toHaveLength(0);
    dialogButton("cancel").click();
    await flush();
    expect(sentRequests).toHaveLength(0);
  });

  test("確認すると送り、受理の応答を表示する。yaw 未指定は covariance[35] が負で届く", async () => {
    writeGate.enable();
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");
    type("initial-pose-z", "40.5");

    buttonControl("initial-pose-send").click();
    await flush();
    expect(document.body.querySelector(".confirm-dialog")?.textContent).toContain("未指定");
    dialogButton("confirm").click();
    await flush();

    expect(sentRequests).toHaveLength(1);
    const request = sentRequests[0] as { pose: { pose: { pose: { position: unknown }; covariance: Float64Array } } };
    expect(request.pose.pose.pose.position).toEqual({ x: 1, y: 2, z: 40.5 });
    expect(request.pose.pose.covariance[35]).toBeLessThan(0);
    expect(control("initial-pose-result").textContent).toBe("受理されました: initialized");
  });

  test("INITIALIZING 以外の状態では、確認画面に位置推定がリセットされる警告を出す。INITIALIZING なら出さない", async () => {
    writeGate.enable();
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");
    type("initial-pose-z", "40.5");
    for (const [state, hasWarning] of [[0, false], [1, true], [2, true], [3, true], [4, true]] as const) {
      topicStore.put(topicNames.localizationStatus, { state }, 0n);

      buttonControl("initial-pose-send").click();
      await flush();

      expect(document.body.querySelector(".confirm-warning") !== null).toBe(hasWarning);
      if (hasWarning) expect(document.body.querySelector(".confirm-warning")?.textContent).toContain("odom が一時止まります");
      dialogButton("cancel").click();
      await flush();
    }
  });

  test("mission が走行中なら確認画面を出さず、送らずに一時停止・停止を促す。一時停止中や古い feedback なら送れる", async () => {
    writeGate.enable();
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");
    type("initial-pose-z", "40.5");
    topicStore.put(`${actionRoot}/feedback`, { state: "FOLLOWING" }, 0n);

    buttonControl("initial-pose-send").click();
    await flush();

    expect(document.body.querySelector(".confirm-dialog")).toBeNull();
    expect(sentRequests).toHaveLength(0);
    expect(buttonControl("initial-pose-send").disabled).toBe(true);
    expect(control("initial-pose-blockers").textContent).toContain("先に mission を一時停止・停止してください");

    topicStore.put(`${actionRoot}/feedback`, { state: "PAUSED" }, 0n);
    expect(control("initial-pose-blockers").textContent).toBe("");
    buttonControl("initial-pose-send").click();
    await flush();
    expect(document.body.querySelector(".confirm-dialog")).not.toBeNull();
    dialogButton("cancel").click();
  });

  test("mission が終わって feedback が止まると、5 秒後に走行中の理由が消えて送れるようになる。パネルを閉じるとタイマーは止まる", () => {
    vi.useFakeTimers();
    try {
      dispose();
      topicStore = new TopicStore();
      container.replaceChildren();
      dispose = mountPanel(container, createContext());
      writeGate.enable();
      type("initial-pose-x", "1");
      type("initial-pose-y", "2");
      type("initial-pose-z", "40.5");
      topicStore.put(`${actionRoot}/feedback`, { state: "FOLLOWING" }, 0n);
      expect(buttonControl("initial-pose-send").disabled).toBe(true);
      expect(control("initial-pose-blockers").textContent).toContain("mission が走行中");

      vi.advanceTimersByTime(4900);
      expect(buttonControl("initial-pose-send").disabled).toBe(true);
      vi.advanceTimersByTime(200);

      expect(control("initial-pose-blockers").textContent).toBe("");
      expect(buttonControl("initial-pose-send").disabled).toBe(false);
      topicStore.put(`${actionRoot}/feedback`, { state: "FOLLOWING" }, 0n);
      expect(vi.getTimerCount()).toBe(1);
      dispose();
      expect(vi.getTimerCount()).toBe(0);
      dispose = mountPanel(container, createContext());
    } finally {
      vi.useRealTimers();
    }
  });

  test("地図をクリックしただけでは、手で入れた yaw の指定を未指定に戻さない", () => {
    inputControl("initial-pose-yaw-specified").click();
    type("initial-pose-yaw", "45");

    viewApi.notifyInitialPosePick({ x: 3, y: 4, yawRadians: undefined, groundHeight: undefined });

    expect(inputControl("initial-pose-yaw-specified").checked).toBe(true);
    expect(inputControl("initial-pose-yaw").value).toBe("45");
  });

  test("拒否の応答は message つきで表示する", async () => {
    respond = acceptedResponse("not active", false);
    writeGate.enable();
    type("initial-pose-x", "1");
    type("initial-pose-y", "2");
    type("initial-pose-z", "40.5");

    buttonControl("initial-pose-send").click();
    await flush();
    dialogButton("confirm").click();
    await flush();

    expect(control("initial-pose-result").textContent).toBe("拒否されました: not active");
  });

  test("自己位置の状態を表示し、更新に追従する", () => {
    expect(control("initial-pose-localization").textContent).toContain("データなし");

    topicStore.put(topicNames.localizationStatus, { state: 1 }, 0n);

    expect(control("initial-pose-localization").textContent).toContain("TRACKING");
  });

  test("地図で設定するモードは、押すと入り、パネルを閉じると終わる。クリックで位置、ドラッグで向きが入る", () => {
    buttonControl("initial-pose-mode").click();
    expect(viewApi.isInitialPoseMode()).toBe(true);

    viewApi.notifyInitialPosePick({ x: 3, y: 4, yawRadians: undefined, groundHeight: 41.25 });
    expect(inputControl("initial-pose-x").value).toBe("3.00");
    expect(inputControl("initial-pose-z").value).toBe("41.25");
    expect(inputControl("initial-pose-yaw-specified").checked).toBe(false);

    viewApi.notifyInitialPosePick({ x: 3, y: 4, yawRadians: Math.PI, groundHeight: 41.25 });
    expect(inputControl("initial-pose-yaw-specified").checked).toBe(true);
    expect(inputControl("initial-pose-yaw").value).toBe("180.0");

    dispose();
    expect(viewApi.isInitialPoseMode()).toBe(false);
    dispose = mountPanel(container, createContext());
  });

  test("地図の高さで決めた z は、x, y を手で変えると新しい位置の高さに取り直し、点が無ければ確認を促す", () => {
    let height: number | undefined = 50;
    const release = viewApi.registerMapHeightProvider(() => height);
    viewApi.notifyInitialPosePick({ x: 3, y: 4, yawRadians: undefined, groundHeight: 41.25 });

    type("initial-pose-x", "9");
    expect(inputControl("initial-pose-z").value).toBe("50.00");
    expect(control("initial-pose-z-source").textContent).toContain("地図の点群");

    height = undefined;
    type("initial-pose-y", "8");
    expect(inputControl("initial-pose-z").value).toBe("50.00");
    expect(control("initial-pose-z-source").textContent).toContain("z を確かめてください");
    release();
  });

  test("z を自分で入れたあとは、x, y を変えても z を上書きしない", () => {
    const release = viewApi.registerMapHeightProvider(() => 50);
    viewApi.notifyInitialPosePick({ x: 3, y: 4, yawRadians: undefined, groundHeight: 41.25 });
    type("initial-pose-z", "40");

    type("initial-pose-x", "9");

    expect(inputControl("initial-pose-z").value).toBe("40");
    expect(control("initial-pose-z-source").textContent).toBe("");
    release();
  });

  test("前回の自己位置の z があれば、開いたときの z の既定にして、base_footprint か base_link かを表示する", () => {
    dispose();
    viewApi.rememberRobotHeight({ z: 41.5, frame: "base_footprint" });
    container.replaceChildren();
    dispose = mountPanel(container, createContext());

    expect(inputControl("initial-pose-z").value).toBe("41.50");
    expect(control("initial-pose-z-source").textContent).toContain("base_footprint");
  });
});

