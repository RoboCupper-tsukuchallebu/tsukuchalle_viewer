import { describe, expect, test } from "vitest";
import type { FoxgloveClient } from "../src/connection/foxgloveClient.ts";
import type { ServiceDescription } from "../src/connection/protocol.ts";
import {
  createInitialPoseRequest, degreesToRadians, describeInitialPose, parseInitialPoseResponse, setInitialPoseServiceName,
} from "../src/control/initialPose.ts";
import { MissionClient } from "../src/control/missionClient.ts";
import { findRequestFieldProblems } from "../src/control/requestFieldCheck.ts";
import { createCdrDecoder, createCdrEncoder } from "../src/decoding/channelDecoder.ts";
import { bridgeSetInitialPoseQualifiedRequestSchema, bridgeSetInitialPoseRequestSchema, bridgeSetInitialPoseResponseSchema } from "./fixtures/bridgeSetInitialPoseSchemas.ts";

const pose = { x: 12.5, y: -3, z: 41.2, yawRadians: degreesToRadians(90) };
const diagonalIndices = [0, 7, 14, 21, 28, 35];

function fakeBridgeClient(requestSchema: string, response: Uint8Array) {
  const sentPayloads: Uint8Array[] = [];
  const description: ServiceDescription = {
    id: 7, name: setInitialPoseServiceName, type: "",
    request: { encoding: "cdr", schemaName: "lightnav_msgs/srv/SetInitialPose_Request", schemaEncoding: "ros2msg", schema: requestSchema },
    response: { encoding: "cdr", schemaName: "lightnav_msgs/srv/SetInitialPose_Response", schemaEncoding: "ros2msg", schema: bridgeSetInitialPoseResponseSchema },
  };
  const client = {
    state: "connected",
    services: new Map([[7, description]]),
    callService: (serviceId: number, payload: Uint8Array) => {
      sentPayloads.push(payload);
      return Promise.resolve({ serviceId, callId: 0, encoding: "cdr", payload: response });
    },
  } as unknown as FoxgloveClient;
  return { client, sentPayloads };
}

const acceptedResponse = createCdrEncoder(bridgeSetInitialPoseResponseSchema)({ accepted: true, message: "initialized" });

describe("初期位置の要求", () => {
  test("yaw を指定すると、z 軸まわりの quaternion と、実機で使った covariance の対角になる", () => {
    const request = createInitialPoseRequest(pose);

    expect(request.pose.header.frame_id).toBe("map");
    expect(request.pose.pose.pose.position).toEqual({ x: 12.5, y: -3, z: 41.2 });
    const { orientation } = request.pose.pose.pose;
    expect(orientation.x).toBe(0);
    expect(orientation.y).toBe(0);
    expect(orientation.z).toBeCloseTo(Math.SQRT1_2, 12);
    expect(orientation.w).toBeCloseTo(Math.SQRT1_2, 12);
    const covariance = request.pose.pose.covariance;
    expect(covariance).toHaveLength(36);
    expect(diagonalIndices.map((index) => covariance[index])).toEqual([0.25, 0.25, 0.1, 0.01, 0.01, 0.1]);
    expect(covariance.filter((value) => value !== 0)).toHaveLength(6);
  });

  test("yaw 未指定は orientation が単位元で covariance[35] が負になる", () => {
    const request = createInitialPoseRequest({ ...pose, yawRadians: undefined });

    expect(request.pose.pose.pose.orientation).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(request.pose.pose.covariance[35]).toBeLessThan(0);
    expect(request.pose.pose.covariance[28]).toBe(0.01);
  });

  test("yaw 0 を指定したときは単位元でも covariance[35] は正のまま（未指定と区別できる）", () => {
    const request = createInitialPoseRequest({ ...pose, yawRadians: 0 });

    expect(request.pose.pose.pose.orientation).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    expect(request.pose.pose.covariance[35]).toBe(0.1);
  });

  test.each([{ x: Number.NaN }, { y: Infinity }, { z: Number.NaN }, { yawRadians: Number.NaN }])("有限でない値 %j は要求を作らない", (override) => {
    expect(() => createInitialPoseRequest({ ...pose, ...override })).toThrow("初期位置が不正です");
  });

  test("確認画面の行に x, y, z, yaw が出て、未指定はそのことが書かれる", () => {
    expect(describeInitialPose(pose)).toEqual(["x: 12.50 m / y: -3.00 m / z: 41.20 m（map 座標）", "yaw: 90.0 deg"]);
    expect(describeInitialPose({ ...pose, yawRadians: undefined })[1]).toContain("未指定");
  });

  test("応答は accepted と message を読む。accepted が無ければ拒む", () => {
    expect(parseInitialPoseResponse({ accepted: false, message: "no map" })).toEqual({ accepted: false, message: "no map" });
    expect(() => parseInitialPoseResponse({ message: "x" })).toThrow("accepted");
  });
});

describe("要求の欄と schema の一致の検証", () => {
  test("bridge の schema と一致する要求は問題なし", () => {
    expect(findRequestFieldProblems(bridgeSetInitialPoseRequestSchema, createInitialPoseRequest(pose))).toEqual([]);
  });

  test("欄が足りなければ、黙って 0 で埋めずに欄の位置を挙げる", () => {
    const request = createInitialPoseRequest(pose);
    const { position: _position, ...poseWithoutPosition } = request.pose.pose.pose;
    const broken = { pose: { ...request.pose, pose: { ...request.pose.pose, pose: poseWithoutPosition } } };

    expect(findRequestFieldProblems(bridgeSetInitialPoseRequestSchema, broken)).toEqual(["request.pose.pose.pose.position: 要求に欄がありません"]);
  });

  test("型名を ros2 の完全な形（pkg/msg/Type）で書いた schema でも、一致する要求は問題なし、欄が足りなければ挙げる", () => {
    const request = createInitialPoseRequest(pose);
    expect(bridgeSetInitialPoseQualifiedRequestSchema).toContain("geometry_msgs/msg/PoseWithCovarianceStamped pose");
    expect(bridgeSetInitialPoseQualifiedRequestSchema).toContain("MSG: std_msgs/msg/Header");

    expect(findRequestFieldProblems(bridgeSetInitialPoseQualifiedRequestSchema, request)).toEqual([]);
    expect(createCdrDecoder(bridgeSetInitialPoseQualifiedRequestSchema)(createCdrEncoder(bridgeSetInitialPoseQualifiedRequestSchema)(request))).toBeDefined();
    const { header: _header, ...withoutHeader } = request.pose;
    expect(findRequestFieldProblems(bridgeSetInitialPoseQualifiedRequestSchema, { pose: withoutHeader })).toEqual(["request.pose.header: 要求に欄がありません"]);
  });

  test("covariance の長さが 36 でなければ挙げる", () => {
    const request = createInitialPoseRequest(pose);
    const broken = { pose: { ...request.pose, pose: { ...request.pose.pose, covariance: [0, 0, 0] } } };

    expect(findRequestFieldProblems(bridgeSetInitialPoseRequestSchema, broken)).toEqual(["request.pose.pose.covariance: 配列の長さが 3 です（schema は 36）"]);
  });

  test("schema が平ら（pose が無く header が直接ある）なら、不足と余りの両方を挙げる", () => {
    const flatSchema = bridgeSetInitialPoseRequestSchema.replace("geometry_msgs/PoseWithCovarianceStamped pose   #", "std_msgs/Header header   #");

    const problems = findRequestFieldProblems(flatSchema, createInitialPoseRequest(pose));

    expect(problems).toContain("request.header: 要求に欄がありません");
    expect(problems).toContain("request.pose: schema に欄がありません");
  });
});

describe("foxglove_bridge が広告するスキーマでの初期位置の送信", () => {
  test("書いた payload を schema で読み戻すと要求と同じ。応答の accepted と message が返る", async () => {
    const { client, sentPayloads } = fakeBridgeClient(bridgeSetInitialPoseRequestSchema, acceptedResponse);

    const response = await new MissionClient(client).setInitialPose(pose);

    expect(response).toEqual({ accepted: true, message: "initialized" });
    const payload = sentPayloads[0];
    if (!payload) throw new Error("サービスが呼ばれていない");
    const decoded = createCdrDecoder(bridgeSetInitialPoseRequestSchema)(payload) as ReturnType<typeof createInitialPoseRequest>;
    const expected = createInitialPoseRequest(pose);
    expect(decoded.pose.header).toEqual(expected.pose.header);
    expect(decoded.pose.pose.pose).toEqual(expected.pose.pose.pose);
    expect(Array.from(decoded.pose.pose.covariance)).toEqual(expected.pose.pose.covariance);
  });

  test("schema と合わない広告のときは、送らずに理由を出す", async () => {
    const flatSchema = bridgeSetInitialPoseRequestSchema.replace("geometry_msgs/PoseWithCovarianceStamped pose   #", "std_msgs/Header header   #");
    const { client, sentPayloads } = fakeBridgeClient(flatSchema, acceptedResponse);

    await expect(new MissionClient(client).setInitialPose(pose)).rejects.toThrow("bridge の schema と一致しません（送っていません）");
    expect(sentPayloads).toHaveLength(0);
  });

  test("書き込み接続が無ければ送れない", async () => {
    await expect(new MissionClient(null).setInitialPose(pose)).rejects.toThrow("書き込み接続がありません");
  });

  test("サービスが広告されていなければ名前を挙げて失敗する", async () => {
    const client = { state: "connected", services: new Map() } as unknown as FoxgloveClient;

    await expect(new MissionClient(client).setInitialPose(pose)).rejects.toThrow(setInitialPoseServiceName);
  });
});
