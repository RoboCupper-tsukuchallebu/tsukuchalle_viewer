// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import type { ServiceDescription } from "../../src/connection/protocol.ts";
import { evaluatePoseServiceName } from "../../src/control/evaluatePose.ts";
import { setInitialPoseServiceName } from "../../src/control/initialPose.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { createCdrDecoder, createCdrEncoder } from "../../src/decoding/channelDecoder.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { evaluationTiming } from "../../src/panels/initialPose/evaluationScheduler.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { bridgeEvaluatePoseRequestSchema, bridgeEvaluatePoseResponseSchema } from "../fixtures/bridgeEvaluatePoseSchemas.ts";
import { bridgeSetInitialPoseRequestSchema, bridgeSetInitialPoseResponseSchema } from "../fixtures/bridgeSetInitialPoseSchemas.ts";

const setInitialPoseId = 1;
const evaluatePoseId = 2;

let container: HTMLElement;
let writeGate: WriteGate;
let evaluateRequests: unknown[];
let evaluateResponse: Record<string, unknown>;
let dispose: () => void;
let mountPanel: typeof import("../../src/panels/initialPose/index.ts").mountPanel;
let viewApi: typeof import("../../src/panels/3d/viewApi.ts");

function description(id: number, name: string, requestSchema: string, responseSchema: string): ServiceDescription {
  return {
    id, name, type: "",
    request: { encoding: "cdr", schemaName: "x", schemaEncoding: "ros2msg", schema: requestSchema },
    response: { encoding: "cdr", schemaName: "y", schemaEncoding: "ros2msg", schema: responseSchema },
  };
}

function createContext(hasEvaluateService: boolean): PanelContext {
  const services = new Map<number, ServiceDescription>([[setInitialPoseId, description(setInitialPoseId, setInitialPoseServiceName, bridgeSetInitialPoseRequestSchema, bridgeSetInitialPoseResponseSchema)]]);
  if (hasEvaluateService) {
    services.set(evaluatePoseId, description(evaluatePoseId, evaluatePoseServiceName, bridgeEvaluatePoseRequestSchema, bridgeEvaluatePoseResponseSchema));
  }
  const writing = {
    state: "connected",
    services,
    channels: new Map(),
    subscribeToTopic: () => () => undefined,
    on: () => () => undefined,
    callService: (serviceId: number, payload: Uint8Array) => {
      if (serviceId === evaluatePoseId) {
        evaluateRequests.push(createCdrDecoder(bridgeEvaluatePoseRequestSchema)(payload));
        return Promise.resolve({ serviceId, callId: 0, encoding: "cdr", payload: createCdrEncoder(bridgeEvaluatePoseResponseSchema)(evaluateResponse) });
      }
      return Promise.resolve({ serviceId, callId: 0, encoding: "cdr", payload: createCdrEncoder(bridgeSetInitialPoseResponseSchema)({ accepted: true, message: "ok" }) });
    },
  } as unknown as FoxgloveClient;
  return { connections: { viewing: writing, writing }, topicStore: new TopicStore(), writeGate } as unknown as PanelContext;
}

function control(name: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-control="${name}"]`);
  if (!element) throw new Error(`要素が無い: ${name}`);
  return element;
}

function type(name: string, value: string): void {
  const input = control(name) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

function enterCandidate(): void {
  type("initial-pose-x", "1.5");
  type("initial-pose-y", "-2");
  type("initial-pose-z", "40");
  (control("initial-pose-yaw-specified") as HTMLInputElement).click();
  type("initial-pose-yaw", "90");
}

async function mount(hasEvaluateService: boolean): Promise<void> {
  dispose = mountPanel(container, createContext(hasEvaluateService));
  await Promise.resolve();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  viewApi = await import("../../src/panels/3d/viewApi.ts");
  ({ mountPanel } = await import("../../src/panels/initialPose/index.ts"));
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  writeGate = new WriteGate();
  evaluateRequests = [];
  evaluateResponse = { success: true, message: "", inlier_ratio: 0.72, refined_dx: 0.1, refined_dy: 0, refined_dyaw: 0.01, would_track: true };
});

afterEach(() => {
  dispose();
  viewApi.setInitialPoseMode(false);
  vi.useRealTimers();
});

describe("送る前の照合の当たり", () => {
  test("位置と向きが決まって少し待つと、map の x, y と yaw（rad）で評価し、良い・インライア率・ずれを出す", async () => {
    await mount(true);
    expect(control("initial-pose-evaluation").textContent).toContain("位置と向きを決めると");

    enterCandidate();
    expect(evaluateRequests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    expect(evaluateRequests).toHaveLength(1);
    const request = evaluateRequests[0] as { x: number; y: number; yaw: number };
    expect(request.x).toBe(1.5);
    expect(request.y).toBe(-2);
    expect(request.yaw).toBeCloseTo(Math.PI / 2, 9);
    const evaluation = control("initial-pose-evaluation");
    expect(evaluation.textContent).toContain("良い");
    expect(evaluation.textContent).toContain("72%");
    expect(evaluation.dataset["grade"]).toBe("good");
  });

  test("追従できない見込みなら悪いの色にする", async () => {
    evaluateResponse = { ...evaluateResponse, inlier_ratio: 0.1, would_track: false };
    await mount(true);

    enterCandidate();
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    expect(control("initial-pose-evaluation").dataset["grade"]).toBe("bad");
    expect(control("initial-pose-evaluation").textContent).toContain("悪い");
  });

  test("サービスが無い（lightnav が古い・止まっている）と評価できないと出し、送ることは止めない", async () => {
    await mount(false);
    writeGate.enable();

    enterCandidate();
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    const evaluation = control("initial-pose-evaluation");
    expect(evaluation.textContent).toContain("評価できない");
    expect(evaluation.textContent).toContain("送ることはできます");
    expect(evaluation.dataset["grade"]).toBe("unavailable");
    expect((control("initial-pose-send") as HTMLButtonElement).disabled).toBe(false);
  });

  test("lightnav が評価できないと返したら（success=false）、理由を出し、送ることは止めない", async () => {
    evaluateResponse = { ...evaluateResponse, success: false, message: "localization mode ではありません" };
    await mount(true);
    writeGate.enable();

    enterCandidate();
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    expect(control("initial-pose-evaluation").textContent).toContain("評価できない: localization mode ではありません");
    expect((control("initial-pose-send") as HTMLButtonElement).disabled).toBe(false);
  });

  test("z が空でも、x, y, yaw がそろえば評価する（評価は z を使わない）", async () => {
    await mount(true);
    type("initial-pose-x", "1.5");
    type("initial-pose-y", "-2");
    (control("initial-pose-yaw-specified") as HTMLInputElement).click();
    type("initial-pose-yaw", "0");

    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    expect(evaluateRequests).toHaveLength(1);
  });

  test("yaw 未指定のときは評価しない", async () => {
    await mount(true);
    type("initial-pose-x", "1.5");
    type("initial-pose-y", "-2");
    type("initial-pose-z", "40");

    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs * 2);

    expect(evaluateRequests).toHaveLength(0);
    expect(control("initial-pose-evaluation").textContent).toContain("位置と向きを決めると");
  });

  test("地図で向きをドラッグしている間は送らず、止まってから 1 回だけ評価する", async () => {
    await mount(true);
    type("initial-pose-z", "40");
    for (const yaw of [0, 0.2, 0.4, 0.6]) {
      viewApi.notifyInitialPosePick({ x: 3, y: 4, yawRadians: yaw, groundHeight: undefined });
      await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs / 3);
    }
    expect(evaluateRequests).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    expect(evaluateRequests).toHaveLength(1);
    expect((evaluateRequests[0] as { yaw: number }).yaw).toBeCloseTo(0.6, 2);
  });

  test("確認画面に、その候補の照合の当たりが出る", async () => {
    await mount(true);
    writeGate.enable();
    enterCandidate();
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    (control("initial-pose-send") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);

    const dialogText = document.body.querySelector(".confirm-dialog")?.textContent ?? "";
    expect(dialogText).toContain("照合の当たり: 良い");
    document.body.querySelector<HTMLButtonElement>('.confirm-dialog [data-role="cancel"]')?.click();
  });
});
