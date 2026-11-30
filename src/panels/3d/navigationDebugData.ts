// 走行のデバッグ表示で読むメッセージの解釈と、文字の組み立て。three には触らない（試験しやすくするため）。
import { topicNames } from "../../config.ts";
import { formatField } from "../status/statusData.ts";
import { formatObstacleStatus } from "./obstacleLayer.ts";
import { isQuaternion, isRecord, isVector } from "./valueGuards.ts";

/** 速度指令から先の動きを描く長さ（秒）と刻み（秒）。 */
export const predictionDurationSeconds = 2;
const predictionStepSeconds = 0.1;
/** 前後の速さがこれより小さく、角速度がある指令を「その場旋回」と呼ぶ。 */
const inPlaceLinearThresholdMps = 0.02;

export type PlanarPose = { frame: string; x: number; y: number; z: number; yawRadians: number };
export type VelocityCommand = { linearMps: number; angularRps: number };
export type ArcLine = { points: [number, number, number][]; isFeasible: boolean; isSelected: boolean; reason: string };
export type ArcCandidates = { frame: string; lines: ArcLine[]; stateText: string };

const markerLineStrip = 4;
const markerTextViewFacing = 9;
const markerActionAdd = 0;
const markerActionDeleteAll = 3;
/** arc_markers.hpp は選ばれた候補を太さ 0.08、他を 0.025 で出す。 */
const selectedLineWidthThreshold = 0.05;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function yawOf(orientation: { x: number; y: number; z: number; w: number }): number {
  const { x, y, z, w } = orientation;
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

/** geometry_msgs/PoseStamped（/lightnav/pose）。 */
export function readPoseStamped(value: unknown): PlanarPose | undefined {
  if (!isRecord(value) || !isRecord(value.header) || typeof value.header.frame_id !== "string" || !isRecord(value.pose)) return undefined;
  const { position, orientation } = value.pose;
  if (!isVector(position) || !isQuaternion(orientation)) return undefined;
  return { frame: value.header.frame_id, x: position.x, y: position.y, z: position.z, yawRadians: yawOf(orientation) };
}

/** geometry_msgs/Twist（/cmd_vel）。lightnav_msgs/VelocityCommand（/lightnav/cmd_vel_raw）は twist の中を読む。 */
export function readVelocityCommand(value: unknown): VelocityCommand | undefined {
  if (!isRecord(value)) return undefined;
  const twist = isRecord(value.twist) ? value.twist : value;
  if (!isRecord(twist.linear) || !isRecord(twist.angular)) return undefined;
  const linearMps = finiteNumber(twist.linear.x);
  const angularRps = finiteNumber(twist.angular.z);
  return linearMps === undefined || angularRps === undefined ? undefined : { linearMps, angularRps };
}

/** 速度指令を predictionDurationSeconds 秒続けたときの、車体座標での通り道（等速円運動）。 */
export function predictedPathPoints(command: VelocityCommand): [number, number][] {
  const points: [number, number][] = [];
  const stepCount = Math.round(predictionDurationSeconds / predictionStepSeconds);
  for (let step = 0; step <= stepCount; step++) {
    const time = step * predictionStepSeconds;
    const heading = command.angularRps * time;
    if (Math.abs(command.angularRps) < 1e-6) {
      points.push([command.linearMps * time, 0]);
    } else {
      const radius = command.linearMps / command.angularRps;
      points.push([radius * Math.sin(heading), radius * (1 - Math.cos(heading))]);
    }
  }
  return points;
}

/** 速度指令で predictionDurationSeconds 秒に回る角度（ラジアン、1 周で頭打ち）。 */
export function predictedTurnRadians(command: VelocityCommand): number {
  const turn = command.angularRps * predictionDurationSeconds;
  return Math.max(-2 * Math.PI, Math.min(2 * Math.PI, turn));
}

export function isInPlaceRotation(command: VelocityCommand): boolean {
  return Math.abs(command.linearMps) < inPlaceLinearThresholdMps && command.angularRps !== 0;
}

export function formatVelocityCommand(label: string, value: unknown): string {
  if (value === undefined) return `${label}: データなし`;
  const command = readVelocityCommand(value);
  if (!command) return `${label}: 形式を読めません`;
  const direction = command.linearMps > 0 ? "前進" : command.linearMps < 0 ? "後退" : "停止";
  const turn = command.angularRps > 0 ? "左回り" : command.angularRps < 0 ? "右回り" : "回転なし";
  const spin = isInPlaceRotation(command) ? "（その場旋回）" : "";
  return `${label}: 前後 ${command.linearMps.toFixed(2)} m/s（${direction}） / 角速度 ${command.angularRps.toFixed(2)} rad/s（${turn}）${spin}`;
}

/** lightnav_msgs/FollowStatus（/lightnav/follow_status）。 */
export function formatFollowStatus(value: unknown): string {
  if (value === undefined) return "追従: データなし";
  if (!isRecord(value) || typeof value.state !== "number" || typeof value.active_layer !== "number") return "追従: 形式を読めません";
  const number = (name: string, unit: string) => {
    const item = finiteNumber(value[name]);
    return item === undefined ? "不明" : `${item.toFixed(2)} ${unit}`;
  };
  return [
    `追従: ${formatField("state", value.state, topicNames.followStatus)}`,
    `層 ${formatField("active_layer", value.active_layer, topicNames.followStatus)}`,
    `経路から ${number("path_deviation_m", "m")}`,
    `残り ${number("remaining_distance_m", "m")}`,
    `指令 v ${number("commanded_linear_mps", "m/s")} w ${number("commanded_angular_rps", "rad/s")}`,
    `stuck ${value.is_stuck === true ? "はい" : value.is_stuck === false ? "いいえ" : "不明"}`,
  ].join(" / ");
}

/** lightnav_msgs/ObstacleStatus（/lightnav/obstacle_status）。stop・slow・最近傍に、古い入力を足す。 */
export function formatObstacleDebug(value: unknown): string {
  if (value === undefined) return "障害物: データなし";
  const base = formatObstacleStatus(value);
  if (!isRecord(value)) return `障害物: ${base}`;
  const sources = Array.isArray(value.stale_sources) ? value.stale_sources.filter((item): item is string => typeof item === "string") : [];
  const stale = value.is_input_stale === true ? `入力が古い（${sources.join(", ") || "不明"}）` : "入力は新しい";
  return `障害物: ${base} / ${stale}`;
}

function readArcLine(marker: Record<string, unknown>): ArcLine | undefined {
  if (!Array.isArray(marker.points) || !isRecord(marker.scale) || !isRecord(marker.color)) return undefined;
  const points: [number, number, number][] = [];
  for (const point of marker.points) {
    if (!isVector(point)) return undefined;
    points.push([point.x, point.y, point.z]);
  }
  const isFeasible = (finiteNumber(marker.color.g) ?? 0) > 0.5;
  const width = finiteNumber(marker.scale.x) ?? 0;
  const reason = typeof marker.ns === "string" ? marker.ns : "";
  return { points, isFeasible, isSelected: isFeasible && width > selectedLineWidthThreshold, reason };
}

/**
 * visualization_msgs/MarkerArray（/lightnav/controller/arc_candidates）。
 * controller は毎回 DELETEALL を先頭に置いて全部を出し直すので、1 つのメッセージを今の姿として読む。
 * LINE_STRIP は回避の候補（緑 = 実行可能、赤 = 却下、太い = 選ばれた候補）、TEXT_VIEW_FACING は回避の状態。
 */
export function readArcCandidates(value: unknown): ArcCandidates | undefined {
  if (!isRecord(value) || !Array.isArray(value.markers)) return undefined;
  let frame = "";
  let lines: ArcLine[] = [];
  let stateText = "";
  for (const marker of value.markers) {
    if (!isRecord(marker) || !isRecord(marker.header) || typeof marker.header.frame_id !== "string") return undefined;
    frame = marker.header.frame_id || frame;
    if (marker.action === markerActionDeleteAll) {
      lines = [];
      stateText = "";
      continue;
    }
    if (marker.action !== markerActionAdd) continue;
    if (marker.type === markerTextViewFacing && typeof marker.text === "string") stateText = marker.text;
    if (marker.type !== markerLineStrip) continue;
    const line = readArcLine(marker);
    if (!line) return undefined;
    lines.push(line);
  }
  return { frame, lines, stateText };
}

export function formatArcCandidates(value: unknown): string {
  if (value === undefined) return "回避の候補: データなし";
  const candidates = readArcCandidates(value);
  if (!candidates) return "回避の候補: 形式を読めません";
  if (candidates.lines.length === 0) return "回避の候補: なし（回避していない）";
  const feasibleCount = candidates.lines.filter((line) => line.isFeasible).length;
  const reasons = [...new Set(candidates.lines.filter((line) => !line.isFeasible).map((line) => line.reason))].join(", ");
  const selected = candidates.lines.some((line) => line.isSelected) ? "選択あり" : "選択なし";
  return `回避の候補: ${candidates.lines.length} 本（実行可能 ${feasibleCount}、${selected}${reasons ? `、却下の理由 ${reasons}` : ""}） / ${candidates.stateText || "状態の文なし"}`;
}

/** lightnav_msgs/PathWithId の waypoint_indices が指す、経路の点の番号。範囲の外は捨てる。 */
export function waypointPoseIndices(value: unknown, poseCount: number): number[] {
  if (!isRecord(value) || !("waypoint_indices" in value)) return [];
  const indices = value.waypoint_indices;
  if (!(Array.isArray(indices) || ArrayBuffer.isView(indices)) || !("length" in indices)) return [];
  return Array.from(indices as ArrayLike<unknown>)
    .filter((index): index is number => typeof index === "number" && Number.isInteger(index) && index >= 0 && index < poseCount);
}
