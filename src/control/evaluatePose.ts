/**
 * lightnav の初期位置の候補の照合の当たり（lightnav_msgs/srv/EvaluatePose、Issue #48）。
 * 読むだけのサービスで、自己位置の状態・推定・odom・地図を変えない。localization モードで active のときだけ評価する。
 * 前の評価が終わる前に呼ぶと success=false, message="busy" が返る。
 */
export const evaluatePoseServiceName = "/localization_node/evaluate_initial_pose";

/** ノードの評価の時間の目安は約 1 秒。通信の遅れを見込んで長めにする。 */
export const evaluatePoseTimeoutMs = 5000;

export type PoseCandidate = { x: number; y: number; yawRadians: number };

export type EvaluatePoseRequest = { x: number; y: number; yaw: number };

export type PoseEvaluation = {
  /** false は「評価できなかった」（理由は message）。「悪い位置」ではない。 */
  success: boolean;
  message: string;
  /** LocalizationStatus.last_inlier_ratio と同じ定義（0〜1）。 */
  inlierRatio: number;
  /** 局所で合わせた結果から要求を引いたもの（map 座標、m）。 */
  refinedDx: number;
  refinedDy: number;
  /** rad、[-pi, pi]。 */
  refinedDyaw: number;
  /** インライア率が追従（TRACKING）の基準を満たし、合わせが収束した。 */
  wouldTrack: boolean;
};

export type EvaluationGrade = "good" | "caution" | "bad" | "unavailable";

/**
 * 「注意」にする、合わせた後のずれの閾値。送った位置で始まる（lightnav #138 の「置いた位置をずらさない」）ので、
 * 合わせると大きく動く候補は、追従できても始まりの位置が外れている。値はビューア側の目安（lightnav の設定ではない）。
 */
export const evaluationThresholds = {
  cautionOffsetMeters: 0.5,
  cautionYawRadians: 5 * Math.PI / 180,
} as const;

export function createEvaluatePoseRequest(candidate: PoseCandidate): EvaluatePoseRequest {
  if (![candidate.x, candidate.y, candidate.yawRadians].every(Number.isFinite)) throw new Error("候補が不正です（x, y, yaw は有限の数）");
  return { x: candidate.x, y: candidate.y, yaw: candidate.yawRadians };
}

function readNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number") throw new Error(`応答に ${key} がありません`);
  return value;
}

function readBoolean(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") throw new Error(`応答に ${key} がありません`);
  return value;
}

export function parseEvaluatePoseResponse(value: unknown): PoseEvaluation {
  if (value === null || typeof value !== "object") throw new Error("応答の形が不正です");
  const record = value as Record<string, unknown>;
  return {
    success: readBoolean(record, "success"),
    message: typeof record["message"] === "string" ? record["message"] : "",
    inlierRatio: readNumber(record, "inlier_ratio"),
    refinedDx: readNumber(record, "refined_dx"),
    refinedDy: readNumber(record, "refined_dy"),
    refinedDyaw: readNumber(record, "refined_dyaw"),
    wouldTrack: readBoolean(record, "would_track"),
  };
}

export function refinedOffsetMeters(evaluation: PoseEvaluation): number {
  return Math.hypot(evaluation.refinedDx, evaluation.refinedDy);
}

export function classifyEvaluation(evaluation: PoseEvaluation): EvaluationGrade {
  if (!evaluation.success) return "unavailable";
  if (!evaluation.wouldTrack) return "bad";
  const isOffsetLarge = refinedOffsetMeters(evaluation) > evaluationThresholds.cautionOffsetMeters
    || Math.abs(evaluation.refinedDyaw) > evaluationThresholds.cautionYawRadians;
  return isOffsetLarge ? "caution" : "good";
}

export const gradeLabels: Record<EvaluationGrade, string> = {
  good: "良い",
  caution: "注意（追従はできそうだが、合わせると位置か向きが大きく動く）",
  bad: "悪い（このままでは追従できない見込み）",
  unavailable: "評価できない",
};

const percent = 100;
const degreesPerRadian = 180 / Math.PI;

/** 画面と確認画面に出す 1 行。 */
export function describeEvaluation(evaluation: PoseEvaluation): string {
  const grade = classifyEvaluation(evaluation);
  if (grade === "unavailable") return `${gradeLabels.unavailable}: ${evaluation.message || "理由は返っていません"}`;
  const ratio = Math.round(evaluation.inlierRatio * percent);
  const offset = refinedOffsetMeters(evaluation).toFixed(2);
  const yawDegrees = (evaluation.refinedDyaw * degreesPerRadian).toFixed(1);
  const components = `dx ${evaluation.refinedDx.toFixed(2)} / dy ${evaluation.refinedDy.toFixed(2)}`;
  return `${gradeLabels[grade]}。インライア率 ${ratio}%、合わせた後のずれ ${offset} m（${components}）/ ${yawDegrees}°`;
}
