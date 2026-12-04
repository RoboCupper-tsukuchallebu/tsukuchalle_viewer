import { degreesToRadians, radiansToDegrees, type InitialPose } from "../../control/initialPose.ts";

export type PoseFormState = {
  x: string;
  y: string;
  z: string;
  /** false なら yaw 未指定（静止スキャンの照合で決める）。 */
  isYawSpecified: boolean;
  yawDegrees: string;
  /** z の出どころ（画面に出す）。 */
  zSource: string;
};

export type ParsedPose = { isValid: true; pose: InitialPose } | { isValid: false; reason: string };

export function emptyPoseFormState(): PoseFormState {
  return { x: "", y: "", z: "", isYawSpecified: false, yawDegrees: "0", zSource: "" };
}

function parseNumber(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text);
}

export function parsePoseForm(state: PoseFormState): ParsedPose {
  const x = parseNumber(state.x);
  const y = parseNumber(state.y);
  const z = parseNumber(state.z);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { isValid: false, reason: "x と y を入れてください（地図をクリックするか、数値で入力）" };
  if (!Number.isFinite(z)) return { isValid: false, reason: "z を入れてください。z=0 は屋外の地図では照合に失敗することがあります（地図の高さを入れる）" };
  if (!state.isYawSpecified) return { isValid: true, pose: { x, y, z, yawRadians: undefined } };
  const yawDegrees = parseNumber(state.yawDegrees);
  if (!Number.isFinite(yawDegrees)) return { isValid: false, reason: "yaw（度）を入れてください" };
  return { isValid: true, pose: { x, y, z, yawRadians: degreesToRadians(yawDegrees) } };
}

/** 照合の当たりの候補（map の x, y と yaw）。評価は z を使わない（ノードが地図の高さから決める）ので、z が空でも作る。 */
export function parseEvaluationCandidate(state: PoseFormState): { x: number; y: number; yawRadians: number } | undefined {
  const x = parseNumber(state.x);
  const y = parseNumber(state.y);
  const yawDegrees = parseNumber(state.yawDegrees);
  if (!state.isYawSpecified || ![x, y, yawDegrees].every(Number.isFinite)) return undefined;
  return { x, y, yawRadians: degreesToRadians(yawDegrees) };
}

const fractionDigits = 2;

/** 前回の自己位置の z の出どころ。base_footprint 以外のときは、高さがずれうることも書く。 */
export function describeLastPoseHeight(frame: string): string {
  return frame === "base_footprint" ? `${zSourceTexts.lastPose}（base_footprint）` : `${zSourceTexts.lastPose}（${frame}。base_footprint の TF が無いので、車体の高さ分ずれうる）`;
}

/** 3D の上で決めた候補を、入力に反映した新しい状態を返す。z は点群の高さがあればそれにし、無ければ今の入力を残す。 */
export function applyPick(
  state: PoseFormState,
  pick: { x: number; y: number; yawRadians: number | undefined; groundHeight: number | undefined },
  fallbackHeight: { z: number; frame: string } | undefined,
): PoseFormState {
  const next: PoseFormState = { ...state, x: pick.x.toFixed(fractionDigits), y: pick.y.toFixed(fractionDigits) };
  // yawRadians が無い（押しただけ）ときは、入力済みの yaw の指定を保つ。未指定に戻すのは「向きを指定する」を外す明示の操作だけ。
  if (pick.yawRadians !== undefined) {
    next.isYawSpecified = true;
    next.yawDegrees = radiansToDegrees(pick.yawRadians).toFixed(1);
  }
  if (pick.groundHeight !== undefined) {
    next.z = pick.groundHeight.toFixed(fractionDigits);
    next.zSource = zSourceTexts.map;
  } else if (state.z.trim() === "" && fallbackHeight !== undefined) {
    next.z = fallbackHeight.z.toFixed(fractionDigits);
    next.zSource = describeLastPoseHeight(fallbackHeight.frame);
  } else if (state.zSource !== "") {
    next.zSource = zSourceTexts.moved;
  }
  return next;
}

export const zSourceTexts = {
  map: "地図の点群（クリック位置の近くの低い点）から決めた値",
  lastPose: "前回の自己位置の z",
  moved: "前の位置で決めた値のまま。x, y を変えたので、z を確かめてください（この近くに地図の点が無い）",
} as const;

/**
 * x, y を変えたあとの z。z を自分で入れていない（決めた方法の表示がある）ときだけ、地図の高さで取り直す。
 * 地図の高さが無ければ z は残し、前の位置で決めた値だと表示する。
 */
export function refreshHeightForPosition(state: PoseFormState, groundHeight: number | undefined): PoseFormState {
  if (state.zSource === "" || !Number.isFinite(parseNumber(state.x)) || !Number.isFinite(parseNumber(state.y))) return state;
  if (groundHeight === undefined) return { ...state, zSource: zSourceTexts.moved };
  return { ...state, z: groundHeight.toFixed(fractionDigits), zSource: zSourceTexts.map };
}
