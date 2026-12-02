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

const fractionDigits = 2;

/** 3D の上で決めた候補を、入力に反映した新しい状態を返す。z は点群の高さがあればそれにし、無ければ今の入力を残す。 */
export function applyPick(
  state: PoseFormState,
  pick: { x: number; y: number; yawRadians: number | undefined; groundHeight: number | undefined },
  fallbackHeight: number | undefined,
): PoseFormState {
  const next: PoseFormState = { ...state, x: pick.x.toFixed(fractionDigits), y: pick.y.toFixed(fractionDigits) };
  if (pick.yawRadians === undefined) {
    next.isYawSpecified = false;
  } else {
    next.isYawSpecified = true;
    next.yawDegrees = radiansToDegrees(pick.yawRadians).toFixed(1);
  }
  if (pick.groundHeight !== undefined) {
    next.z = pick.groundHeight.toFixed(fractionDigits);
    next.zSource = "地図の点群（クリック位置の近くの低い点）から決めた値";
  } else if (state.z.trim() === "" && fallbackHeight !== undefined) {
    next.z = fallbackHeight.toFixed(fractionDigits);
    next.zSource = "前回の自己位置の z（地図の点群が無い）";
  }
  return next;
}
