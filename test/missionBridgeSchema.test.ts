import { describe, expect, test } from "vitest";
import type { FoxgloveClient } from "../src/connection/foxgloveClient.ts";
import type { ServiceDescription } from "../src/connection/protocol.ts";
import { actionRoot, createGoal, MissionClient } from "../src/control/missionClient.ts";
import { missionFeedbackText, missionResultText } from "../src/control/missionResultText.ts";
import { createCdrDecoder, createCdrEncoder } from "../src/decoding/channelDecoder.ts";
import {
  bridgeFeedbackMessageSchema, bridgeGetResultRequestSchema, bridgeGetResultResponseSchema,
  bridgeSendGoalRequestSchema, bridgeSendGoalResponseSchema,
} from "./fixtures/bridgeMissionSchemas.ts";
import { feedbackBytes, goalBytes, goalSchema, resultResponse, uuid } from "./fixtures/missionCdr.ts";

// 2026-11-30 に実機で拒否された 2 点。
const rejectedWaypoints = [
  { x: 141.47, y: 233.45, arrival_radius_m: 2 },
  { x: 145.25, y: 233.31, arrival_radius_m: 2 },
];

function cdrService(id: number, name: string, requestSchema: string, responseSchema: string): ServiceDescription {
  return {
    id, name, type: "",
    request: { encoding: "cdr", schemaName: `${name}_Request`, schemaEncoding: "ros2msg", schema: requestSchema },
    response: { encoding: "cdr", schemaName: `${name}_Response`, schemaEncoding: "ros2msg", schema: responseSchema },
  };
}

/** foxglove_bridge と同じスキーマを広告し、届いた payload を記録する偽のクライアント。 */
function fakeBridgeClient(respond: (serviceId: number) => Uint8Array) {
  const sentPayloads: { serviceId: number; payload: Uint8Array }[] = [];
  const services = new Map<number, ServiceDescription>([
    [1, cdrService(1, `${actionRoot}/send_goal`, bridgeSendGoalRequestSchema, bridgeSendGoalResponseSchema)],
    [2, cdrService(2, `${actionRoot}/get_result`, bridgeGetResultRequestSchema, bridgeGetResultResponseSchema)],
  ]);
  const client = {
    state: "connected",
    services,
    callService: (serviceId: number, payload: Uint8Array) => {
      sentPayloads.push({ serviceId, payload });
      return Promise.resolve({ serviceId, callId: 0, encoding: "cdr", payload: respond(serviceId) });
    },
  } as unknown as FoxgloveClient;
  return { client, sentPayloads };
}

// scripts/generate_mission_cdr.py の goalBytes と同じ内容。
const rclpyGoalWaypoints = [
  { x: 1, y: 2, arrival_radius_m: 0.5, profile: "", arrival_action: 2, wait_s: 5, align_heading: true, heading_rad: 1.5 },
  { x: 3, y: 4, arrival_radius_m: 0, profile: "", arrival_action: 0, wait_s: 0, align_heading: false, heading_rad: 0 },
];
const acceptedResponse = createCdrEncoder(bridgeSendGoalResponseSchema)({ accepted: true, stamp: { sec: 0, nanosec: 0 } });

describe("foxglove_bridge が広告するスキーマでの mission", () => {
  test("send_goal の payload を ROS の SendGoal_Request として読むと waypoint がそろっている", async () => {
    const { client, sentPayloads } = fakeBridgeClient(() => acceptedResponse);
    const goal = createGoal(rejectedWaypoints);

    const response = await new MissionClient(client).sendGoal(goal);

    expect(response).toMatchObject({ accepted: true });
    const payload = sentPayloads[0]?.payload;
    if (!payload) throw new Error("send_goal が呼ばれていない");
    // goalSchema は rclpy の生成したバイト列で確かめた、ROS の SendGoal_Request の形（goal が入れ子）。
    expect(createCdrDecoder(goalSchema)(payload)).toEqual({
      goal_id: { uuid: goal.goal_id.uuid },
      goal: { waypoints: rejectedWaypoints.map((point) => ({ ...point, profile: "", arrival_action: 0, wait_s: 0, align_heading: false, heading_rad: 0 })), start_index: 0 },
    });
  });

  test("平らなスキーマで書いた goal は rclpy のバイト列と、パディングを除いて同じ", () => {
    const encoded = createCdrEncoder(bridgeSendGoalRequestSchema)({
      goal_id: { uuid }, waypoints: rclpyGoalWaypoints, start_index: 0,
    });
    expect([...encoded.slice(0, 24), ...encoded.slice(28)]).toEqual([...goalBytes.slice(0, 24), ...goalBytes.slice(28)]);
  });

  test("createGoal が作った goal を、新しい Waypoint の型の bridge に送ると、rclpy のバイト列と同じ（欄の食い違いで送信が壊れない）", async () => {
    const { client, sentPayloads } = fakeBridgeClient(() => acceptedResponse);
    const goal = createGoal([
      { x: 1, y: 2, arrival_radius_m: 0.5, arrival_action: 2, wait_s: 5, align_heading: false },
      { x: 3, y: 4, arrival_radius_m: 0 },
    ]);

    await new MissionClient(client).sendGoal(goal);

    // rclpy の goalBytes の 1 点目は向き合わせありだが、createGoal は向き合わせを拒むので、その欄（向き合わせと向き）だけ別にそろえて比べる。
    const decoded = createCdrDecoder(goalSchema)(sentPayloads[0]?.payload ?? new Uint8Array());
    expect(decoded).toMatchObject({ goal: { waypoints: [
      { x: 1, y: 2, arrival_radius_m: 0.5, profile: "", arrival_action: 2, wait_s: 5, align_heading: false, heading_rad: 0 },
      { x: 3, y: 4, arrival_radius_m: 0, profile: "", arrival_action: 0, wait_s: 0, align_heading: false, heading_rad: 0 },
    ] } });
  });

  test("到着時の行動の欄が無い古い lightnav の schema には、送らずに断る（欄が黙って落ちて通過になるのを防ぐ）", async () => {
    const oldWaypointSchema = bridgeSendGoalRequestSchema.replace(/float64 arrival_radius_m[\s\S]*?float32 heading_rad[^\n]*\n/, "float64 arrival_radius_m\n");
    expect(oldWaypointSchema).not.toContain("arrival_action");
    const sentPayloads: Uint8Array[] = [];
    const client = {
      state: "connected",
      services: new Map([[1, cdrService(1, `${actionRoot}/send_goal`, oldWaypointSchema, bridgeSendGoalResponseSchema)]]),
      callService: (_serviceId: number, payload: Uint8Array) => { sentPayloads.push(payload); return Promise.resolve({}); },
    } as unknown as FoxgloveClient;

    await expect(new MissionClient(client).sendGoal(createGoal([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 }]))).rejects.toThrow(/送っていません/);
    expect(sentPayloads).toEqual([]);
  });

  test("get_result の応答は平らな形で読み、結果の文に出す", async () => {
    const { client } = fakeBridgeClient(() => resultResponse);
    const goal = createGoal(rejectedWaypoints);

    const result = await new MissionClient(client).getResult(goal.goal_id);

    expect(missionResultText(result)).toBe("結果: 中断（ABORTED）、処理: 失敗、到達数: 2、メッセージ: fail");
  });

  test("feedback トピックは平らな形で読み、状態の文に出す", () => {
    const feedback = createCdrDecoder(bridgeFeedbackMessageSchema)(feedbackBytes);

    expect(missionFeedbackText(feedback)).toBe("状態: PAUSED（一時停止中）、waypoint 番号: 2、残り距離: 1.50 m、障害物による停止: あり");
  });
});
