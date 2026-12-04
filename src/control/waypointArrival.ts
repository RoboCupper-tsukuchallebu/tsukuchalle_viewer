// 点ごとの到着時の行動（lightweight-nav-stack Issue #108、lightnav_msgs/Waypoint の arrival_action など）。
// 検査は lightnav_mission の mission_logic.py（find_waypoint_problem・find_unsupported_feature・find_goal_problem）と同じ。
// lightnav と違うと、ビューアが送れると思った goal を lightnav が拒否する（またはその逆）ので、値と条件は lightnav に合わせる。
import type { Waypoint } from "./missionClient.ts";

/** lightnav_msgs/Waypoint の ARRIVAL_* と同じ値。 */
export const arrivalAction = { pass: 0, stop: 1, wait: 2, pause: 3, manual: 4 } as const;
const knownArrivalActions: readonly number[] = Object.values(arrivalAction);
/** ARRIVAL_WAIT の待ち秒数の上限（lightnav の MAX_WAIT_S）。 */
export const maximumWaitSeconds = 600;

/** 画面に出す名前。手動区間（MANUAL）は lightnav の PR #135 で対応した。止まったあとはパッドの X（またはビューアのボタン）で次の点へ戻る。 */
export const arrivalActionLabels: Readonly<Record<number, string>> = {
  [arrivalAction.pass]: "通過（止まらない）",
  [arrivalAction.stop]: "止まる",
  [arrivalAction.wait]: "待つ",
  [arrivalAction.pause]: "一時停止（再開まで）",
  [arrivalAction.manual]: "手動区間（X で自動に戻る）",
};
export const selectableArrivalActions: readonly number[] = [arrivalAction.pass, arrivalAction.stop, arrivalAction.wait, arrivalAction.pause, arrivalAction.manual];

export type WaypointBehavior = {
  profile: string;
  arrival_action: number;
  wait_s: number;
  align_heading: boolean;
  heading_rad: number;
};

/** 欄が無い点は従来の動き（中間点は通過、最後の点は止まる）。 */
export function behaviorOf(point: Waypoint): WaypointBehavior {
  return {
    profile: point.profile ?? "",
    arrival_action: point.arrival_action ?? arrivalAction.pass,
    wait_s: point.wait_s ?? 0,
    align_heading: point.align_heading ?? false,
    heading_rad: point.heading_rad ?? 0,
  };
}

/** YAML に欄を書かなくてよい点。lightnav の waypoint_to_dict と同じく、向き合わせなしのときの向きは使われないので見ない。 */
export function isDefaultBehavior(point: Waypoint): boolean {
  const behavior = behaviorOf(point);
  return behavior.profile === "" && behavior.arrival_action === arrivalAction.pass && behavior.wait_s === 0 && !behavior.align_heading;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 契約違反の理由。無ければ undefined（find_waypoint_problem）。profile は契約として正しいので、ここでは通す。 */
export function findWaypointProblem(point: Waypoint): string | undefined {
  const behavior = behaviorOf(point);
  if (!isFiniteNumber(point.x) || !isFiniteNumber(point.y)) return "x と y は有限でなければなりません";
  if (!isFiniteNumber(point.arrival_radius_m) || point.arrival_radius_m < 0) return "arrival_radius_m は 0 以上の有限値でなければなりません";
  if (!knownArrivalActions.includes(behavior.arrival_action)) return `arrival_action ${String(behavior.arrival_action)} は未知です`;
  if (!isFiniteNumber(behavior.wait_s) || behavior.wait_s < 0 || behavior.wait_s > maximumWaitSeconds) {
    return `wait_s は 0 以上 ${String(maximumWaitSeconds)} 以下の有限値でなければなりません（${String(behavior.wait_s)}）`;
  }
  if (behavior.align_heading && behavior.arrival_action === arrivalAction.pass) {
    return "align_heading は ARRIVAL_PASS（通過）と両立しません（止まらずに向きは合わせられません）";
  }
  if (behavior.align_heading && !isFiniteNumber(behavior.heading_rad)) return "align_heading のとき heading_rad は有限でなければなりません";
  return undefined;
}

/**
 * 契約としては正しいが、今の lightnav がまだ実行できない指定の理由（find_unsupported_feature）。
 * 向き合わせ（align_heading）は lightnav の PR #132、手動区間（MANUAL）は PR #135 で対応済みなので、ここには無い。
 * lightnav が profile に対応したら、ここを外す（lightnav の mission_logic.py と同時に直す）。
 */
export function findUnsupportedFeature(point: Waypoint): string | undefined {
  const behavior = behaviorOf(point);
  if (behavior.profile !== "") return `profile ${JSON.stringify(behavior.profile)} は未対応です（lightnav の Issue #108 の PR 2 で対応）`;
  return undefined;
}

/**
 * goal を送らない理由（何番目の点かを含む）。送れるなら undefined。
 * startIndex は走り始める点（0 始まり）。lightnav と同じく、飛ばす点も含めて全点を検査する。
 */
export function findGoalProblem(points: readonly Waypoint[], startIndex = 0): string | undefined {
  if (points.length === 0) return "waypoint が 1 点以上ありません";
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= points.length) {
    return `走り始める点（${String(startIndex + 1)} 番目）が一覧（${String(points.length)} 点）の範囲外です`;
  }
  for (const [index, point] of points.entries()) {
    const problem = findWaypointProblem(point) ?? findUnsupportedFeature(point);
    if (problem) return `${String(index + 1)} 番目: ${problem}`;
  }
  return undefined;
}

/** 最後の点の「通過」は、lightnav では「止まる」に読み替わる（lightnav の effective_arrival_action）。 */
export function describeFinalPassNotice(points: readonly Waypoint[]): string | undefined {
  const last = points.at(-1);
  if (!last || behaviorOf(last).arrival_action !== arrivalAction.pass) return undefined;
  return `最後の点（${String(points.length)} 番目）の「通過」は、lightnav では「止まる」として動きます。`;
}

const degreesPerRadian = 180 / Math.PI;

/** 点の行動を 1 つの文字列にしたもの（同じ動きなら同じ文字列）。向き合わせなしのときの向きは使われないので 0 にそろえる。 */
export function behaviorKey(point: Waypoint): string {
  const behavior = behaviorOf(point);
  return JSON.stringify({ ...behavior, heading_rad: behavior.align_heading ? behavior.heading_rad : 0 });
}

/** 画面に出す短い説明（例: 「待つ 5 秒、向き 90.0°」）。既定の動き（通過・待たない・向きなし）なら空。 */
export function describeBehavior(point: Waypoint): string {
  if (isDefaultBehavior(point)) return "";
  const behavior = behaviorOf(point);
  const parts: string[] = [];
  if (behavior.arrival_action !== arrivalAction.pass) {
    const label = arrivalActionLabels[behavior.arrival_action] ?? `行動 ${String(behavior.arrival_action)}`;
    parts.push(behavior.arrival_action === arrivalAction.wait ? `${label} ${String(behavior.wait_s)} 秒` : label);
  } else if (behavior.wait_s !== 0) {
    parts.push(`待ち ${String(behavior.wait_s)} 秒`);
  }
  if (behavior.align_heading) parts.push(`向き ${(behavior.heading_rad * degreesPerRadian).toFixed(1)}°`);
  if (behavior.profile !== "") parts.push(`profile ${behavior.profile}`);
  return parts.join("、");
}

/** 確認の画面に出す、行動のある点の一覧（「2 番目: 一時停止（再開まで）」）。走り始める点より前（飛ばす点）は出さない。無ければ空。 */
export function describeBehaviorLines(points: readonly Waypoint[], startIndex = 0): string[] {
  return points.flatMap((point, index) => index < startIndex || isDefaultBehavior(point) ? [] : [`${String(index + 1)} 番目: ${describeBehavior(point)}`]);
}
