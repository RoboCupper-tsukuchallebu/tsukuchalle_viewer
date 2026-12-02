/**
 * lightnav の localization の初期位置（lightnav_msgs/srv/SetInitialPose）。
 * 要求は geometry_msgs/PoseWithCovarianceStamped（frame は map）。orientation が単位元で covariance[35] < 0 なら yaw 未指定
 * （lightnav_localization の README）。
 */
export const setInitialPoseServiceName = "/localization_node/set_initial_pose";

/**
 * 応答を待つ時間。ノードは yaw の照合の完了を待たずに accepted と message を返す（照合は応答のあとに進む）ので、通常はすぐ返る。
 * 重い処理や通信の遅れに備えて、既定の 5 秒より長くしてある。
 */
export const setInitialPoseTimeoutMs = 30_000;

/** 実機で使った値の対角（x, y, z, roll, pitch, yaw）。 */
const covarianceDiagonal = { x: 0.25, y: 0.25, z: 0.1, roll: 0.01, pitch: 0.01, yaw: 0.1 } as const;
const covarianceSize = 6;
/** yaw 未指定のしるし（covariance[35] を負にする）。 */
const yawUnspecifiedVariance = -1;

export type InitialPose = {
  x: number;
  y: number;
  z: number;
  /** ラジアン。undefined なら yaw 未指定（静止スキャンの照合で決める）。 */
  yawRadians: number | undefined;
};

export type InitialPoseRequest = {
  pose: {
    header: { stamp: { sec: number; nanosec: number }; frame_id: string };
    pose: {
      pose: { position: { x: number; y: number; z: number }; orientation: { x: number; y: number; z: number; w: number } };
      covariance: number[];
    };
  };
};

export type InitialPoseResponse = { accepted: boolean; message: string };

export function isValidInitialPose(pose: InitialPose): boolean {
  return [pose.x, pose.y, pose.z].every(Number.isFinite) && (pose.yawRadians === undefined || Number.isFinite(pose.yawRadians));
}

export function createInitialPoseRequest(pose: InitialPose): InitialPoseRequest {
  if (!isValidInitialPose(pose)) throw new Error("初期位置が不正です（x, y, z, yaw は有限の数）");
  const covariance = new Array<number>(covarianceSize * covarianceSize).fill(0);
  const diagonal = [covarianceDiagonal.x, covarianceDiagonal.y, covarianceDiagonal.z, covarianceDiagonal.roll, covarianceDiagonal.pitch, covarianceDiagonal.yaw];
  diagonal.forEach((variance, index) => { covariance[index * (covarianceSize + 1)] = variance; });
  const halfYaw = (pose.yawRadians ?? 0) / 2;
  if (pose.yawRadians === undefined) covariance[covarianceSize * covarianceSize - 1] = yawUnspecifiedVariance;
  return {
    pose: {
      header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" },
      pose: {
        pose: { position: { x: pose.x, y: pose.y, z: pose.z }, orientation: { x: 0, y: 0, z: Math.sin(halfYaw), w: Math.cos(halfYaw) } },
        covariance,
      },
    },
  };
}

export function parseInitialPoseResponse(value: unknown): InitialPoseResponse {
  if (value === null || typeof value !== "object") throw new Error("応答の形が不正です");
  const record = value as Record<string, unknown>;
  if (typeof record["accepted"] !== "boolean") throw new Error("応答に accepted がありません");
  return { accepted: record["accepted"], message: typeof record["message"] === "string" ? record["message"] : "" };
}

export function radiansToDegrees(radians: number): number {
  return radians * 180 / Math.PI;
}

export function degreesToRadians(degrees: number): number {
  return degrees * Math.PI / 180;
}

/** 確認画面に出す行。yaw 未指定のときはそのことを明示する。 */
export function describeInitialPose(pose: InitialPose): string[] {
  const yawText = pose.yawRadians === undefined
    ? "yaw: 未指定（静止スキャンの照合で決める。失敗することがある）"
    : `yaw: ${radiansToDegrees(pose.yawRadians).toFixed(1)} deg`;
  return [`x: ${pose.x.toFixed(2)} m / y: ${pose.y.toFixed(2)} m / z: ${pose.z.toFixed(2)} m（map 座標）`, yawText];
}
