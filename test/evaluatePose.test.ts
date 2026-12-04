import { describe, expect, test } from "vitest";
import type { FoxgloveClient } from "../src/connection/foxgloveClient.ts";
import type { ServiceDescription } from "../src/connection/protocol.ts";
import {
  classifyEvaluation, createEvaluatePoseRequest, describeEvaluation, evaluatePoseServiceName, evaluationThresholds, parseEvaluatePoseResponse,
  type PoseEvaluation,
} from "../src/control/evaluatePose.ts";
import { MissionClient } from "../src/control/missionClient.ts";
import { createCdrDecoder, createCdrEncoder } from "../src/decoding/channelDecoder.ts";
import { bridgeEvaluatePoseRequestSchema, bridgeEvaluatePoseResponseSchema } from "./fixtures/bridgeEvaluatePoseSchemas.ts";

const candidate = { x: 12.5, y: -3.25, yawRadians: 1.25 };

function fakeBridgeClient(response: Record<string, unknown>) {
  const sentPayloads: Uint8Array[] = [];
  const description: ServiceDescription = {
    id: 9, name: evaluatePoseServiceName, type: "",
    request: { encoding: "cdr", schemaName: "lightnav_msgs/srv/EvaluatePose_Request", schemaEncoding: "ros2msg", schema: bridgeEvaluatePoseRequestSchema },
    response: { encoding: "cdr", schemaName: "lightnav_msgs/srv/EvaluatePose_Response", schemaEncoding: "ros2msg", schema: bridgeEvaluatePoseResponseSchema },
  };
  const payload = createCdrEncoder(bridgeEvaluatePoseResponseSchema)(response);
  const client = {
    state: "connected",
    services: new Map([[9, description]]),
    callService: (serviceId: number, requestPayload: Uint8Array) => {
      sentPayloads.push(requestPayload);
      return Promise.resolve({ serviceId, callId: 0, encoding: "cdr", payload });
    },
  } as unknown as FoxgloveClient;
  return { client, sentPayloads };
}

const goodResponse = { success: true, message: "", inlier_ratio: 0.75, refined_dx: 0.1, refined_dy: -0.05, refined_dyaw: 0.02, would_track: true };

function evaluation(overrides: Partial<PoseEvaluation> = {}): PoseEvaluation {
  return { success: true, message: "", inlierRatio: 0.75, refinedDx: 0.1, refinedDy: -0.05, refinedDyaw: 0.02, wouldTrack: true, ...overrides };
}

describe("照合の当たりの要求と応答", () => {
  test("サービス名は localization_node の evaluate_initial_pose", () => {
    expect(evaluatePoseServiceName).toBe("/localization_node/evaluate_initial_pose");
  });

  test("要求は map 座標の x, y と yaw（rad）だけ", () => {
    expect(createEvaluatePoseRequest(candidate)).toEqual({ x: 12.5, y: -3.25, yaw: 1.25 });
  });

  test.each([{ x: Number.NaN }, { y: Infinity }, { yawRadians: Number.NaN }])("有限でない値 %j は要求を作らない", (override) => {
    expect(() => createEvaluatePoseRequest({ ...candidate, ...override })).toThrow("候補が不正です");
  });

  test("応答の欄を読み、欄が足りなければ拒む", () => {
    expect(parseEvaluatePoseResponse(goodResponse)).toEqual(evaluation());
    expect(() => parseEvaluatePoseResponse({ ...goodResponse, would_track: undefined })).toThrow("would_track");
    expect(() => parseEvaluatePoseResponse({ ...goodResponse, inlier_ratio: "0.5" })).toThrow("inlier_ratio");
    expect(() => parseEvaluatePoseResponse(null)).toThrow("応答の形が不正です");
  });

  test("bridge の schema で書いた要求を読み戻すと同じ値。float32 の応答も読める", async () => {
    const { client, sentPayloads } = fakeBridgeClient(goodResponse);

    const result = await new MissionClient(client).evaluatePose(candidate);

    expect(result.success).toBe(true);
    expect(result.inlierRatio).toBeCloseTo(0.75, 6);
    expect(result.refinedDy).toBeCloseTo(-0.05, 6);
    expect(result.wouldTrack).toBe(true);
    const payload = sentPayloads[0];
    if (!payload) throw new Error("サービスが呼ばれていない");
    expect(createCdrDecoder(bridgeEvaluatePoseRequestSchema)(payload)).toEqual({ x: 12.5, y: -3.25, yaw: 1.25 });
  });

  test("サービスが広告されていなければ名前を挙げて失敗する（評価できない）", async () => {
    const client = { state: "connected", services: new Map() } as unknown as FoxgloveClient;

    await expect(new MissionClient(client).evaluatePose(candidate)).rejects.toThrow(evaluatePoseServiceName);
  });
});

describe("良い・注意・悪いの判定", () => {
  test("追従できて、合わせた後のずれが小さければ良い", () => {
    expect(classifyEvaluation(evaluation())).toBe("good");
  });

  test("追従できないと判定されたら悪い（インライア率が高くても）", () => {
    expect(classifyEvaluation(evaluation({ wouldTrack: false, inlierRatio: 0.9 }))).toBe("bad");
  });

  test("追従はできるが、合わせた後の位置か向きのずれが閾値を超えると注意", () => {
    expect(classifyEvaluation(evaluation({ refinedDx: evaluationThresholds.cautionOffsetMeters + 0.01, refinedDy: 0 }))).toBe("caution");
    expect(classifyEvaluation(evaluation({ refinedDyaw: -(evaluationThresholds.cautionYawRadians + 0.001) }))).toBe("caution");
  });

  test("評価できなかった（success=false）は判定しない", () => {
    expect(classifyEvaluation(evaluation({ success: false, message: "not active" }))).toBe("unavailable");
  });

  test("説明の文にインライア率（%）と、合わせた後のずれ（m と度）が出る", () => {
    const text = describeEvaluation(evaluation({ inlierRatio: 0.723, refinedDx: 0.3, refinedDy: 0.4, refinedDyaw: Math.PI / 36 }));

    expect(text).toContain("72%");
    expect(text).toContain("0.50 m");
    expect(text).toContain("5.0°");
    expect(text).toContain("dx 0.30");
  });

  test("判定の言葉が文の先頭に出る", () => {
    expect(describeEvaluation(evaluation())).toMatch(/^良い/);
    expect(describeEvaluation(evaluation({ wouldTrack: false }))).toMatch(/^悪い/);
    expect(describeEvaluation(evaluation({ refinedDx: 2 }))).toMatch(/^注意/);
  });

  test("評価できないときは理由を出す", () => {
    expect(describeEvaluation(evaluation({ success: false, message: "busy" }))).toBe("評価できない: busy");
  });
});
