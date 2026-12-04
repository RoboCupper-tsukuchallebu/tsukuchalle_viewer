// 取り込んだ点（YAML・ゲームパッド）を、今の一覧にどうつなぐか（置き換え・後ろに足す・前に足す。Issue #45）。
// 点は写すだけで、到達半径・到着時の行動は変えない。検査は取り込む側（parseWaypointsYaml・evaluateGamepadImport）が済ませている。
import type { ConfirmRequest } from "../../control/confirmDialog.ts";
import type { Waypoint } from "../../control/missionClient.ts";
import { arrivalAction, behaviorOf } from "../../control/waypointArrival.ts";

export type ImportMode = "replace" | "append" | "prepend";

export const importModes: readonly ImportMode[] = ["replace", "append", "prepend"];
export const importModeLabels: Readonly<Record<ImportMode, string>> = {
  replace: "置き換え",
  append: "後ろに足す",
  prepend: "前に足す",
};

/** つなぎ目の 2 点がこれより離れていたら、確認の画面で注意する（間に点が無いまま、その間を走るため）。 */
export const largeSeamGapMeters = 5;
const distanceDecimalPlaces = 2;

/** つなぎ目の 2 点（番号は 1 始まり、足したあとの一覧の番号）と、その距離。 */
export type ImportSeam = { beforeNumber: number; afterNumber: number; gapMeters: number };

/** 走り始める点（0 始まり）と、それを人が選んだか（Issue #45 の規則 A）。 */
export type StartChoice = { index: number; isChosen: boolean };

export type ImportPlan = {
  points: readonly Waypoint[];
  /**
   * 足したあとの、走り始める点（0 始まり）。規則 A（ユーザー決定 2026-12-04）:
   * 後ろに足すときはそのまま。前に足すときは、人が選んでいれば同じ点を指すようにずらし、選んでいなければ 0（足した点から）。置き換えなら 0。
   */
  startIndex: number;
  /** 足したあとも、走り始める点を人が選んだままか。置き換え・選んでいない前に足すは false。 */
  isStartChosen: boolean;
  seam?: ImportSeam;
  /** 足す前は最後の点で「通過」（lightnav では止まる）だったが、足したあとに途中の点になり、本当に通過する点の番号（1 始まり）。 */
  demotedFinalNumber?: number;
};

function copyPoints(points: readonly Waypoint[]): Waypoint[] {
  return points.map((point) => ({ ...point }));
}

function seamBetween(before: Waypoint, after: Waypoint, beforeNumber: number): ImportSeam {
  return { beforeNumber, afterNumber: beforeNumber + 1, gapMeters: Math.hypot(after.x - before.x, after.y - before.y) };
}

function isPassing(point: Waypoint | undefined): boolean {
  return point !== undefined && behaviorOf(point).arrival_action === arrivalAction.pass;
}

/** 取り込んだあとの一覧を作る。一覧が空なら、どの読み込み方でも置き換えと同じ。渡した配列と点は書き換えない。 */
export function planImport(current: readonly Waypoint[], currentStart: StartChoice, incoming: readonly Waypoint[], mode: ImportMode): ImportPlan {
  const currentLast = current.at(-1);
  const currentFirst = current[0];
  const incomingFirst = incoming[0];
  const incomingLast = incoming.at(-1);
  if (mode === "replace" || !currentFirst || !currentLast || !incomingFirst || !incomingLast) {
    return { points: copyPoints(incoming), startIndex: 0, isStartChosen: false };
  }
  if (mode === "append") {
    return {
      points: [...copyPoints(current), ...copyPoints(incoming)],
      startIndex: currentStart.index,
      isStartChosen: currentStart.isChosen,
      seam: seamBetween(currentLast, incomingFirst, current.length),
      ...(isPassing(currentLast) ? { demotedFinalNumber: current.length } : {}),
    };
  }
  return {
    points: [...copyPoints(incoming), ...copyPoints(current)],
    startIndex: currentStart.isChosen ? currentStart.index + incoming.length : 0,
    isStartChosen: currentStart.isChosen,
    seam: seamBetween(incomingLast, currentFirst, incoming.length),
    ...(isPassing(incomingLast) ? { demotedFinalNumber: incoming.length } : {}),
  };
}

export type ImportConfirmationInput = {
  title: string;
  /** 「route.yaml の」「ゲームパッドの」のように、点の数の前に置く言葉。 */
  sourcePhrase: string;
  current: readonly Waypoint[];
  currentStart: StartChoice;
  incomingCount: number;
  mode: ImportMode;
  plan: ImportPlan;
};

function describeMerge({ sourcePhrase, current, incomingCount, mode, plan }: ImportConfirmationInput): string {
  const total = plan.points.length;
  if (mode === "append") {
    return `今の一覧の ${String(current.length)} 点の後ろに、${sourcePhrase} ${String(incomingCount)} 点を足します（合わせて ${String(total)} 点。足した点は ${String(current.length + 1)}〜${String(total)} 番目）。`;
  }
  if (mode === "prepend") {
    return `今の一覧の ${String(current.length)} 点の前に、${sourcePhrase} ${String(incomingCount)} 点を足します（合わせて ${String(total)} 点。足した点は 1〜${String(incomingCount)} 番目、今の点は ${String(incomingCount + 1)}〜${String(total)} 番目）。`;
  }
  return `今の一覧の ${String(current.length)} 点を、${sourcePhrase} ${String(incomingCount)} 点で置き換えます（追記ではありません）。`;
}

const automaticStartExplanation = "送るときに、ロボットの位置から通過した点を飛ばして決めます";

function describeStartChange(currentStart: StartChoice, plan: ImportPlan, mode: ImportMode): string[] {
  const currentIndex = currentStart.index;
  // 取り込んだあと「自動」になるとき（選んでいない・置き換え）。選んでいないまま前に足すときは、どう決まるかをはっきり出す（規則 A・決定 4）。
  if (!plan.isStartChosen) {
    if (currentStart.isChosen) return [`走り始める点: ${String(currentIndex + 1)} 番目 → 自動（${automaticStartExplanation}）`];
    return mode === "prepend" ? [`走り始める点: 自動（選んでいないので、${automaticStartExplanation}）`] : [];
  }
  // ここからは手で選んだ点を、足したあとも指し続けるとき（後ろに足す・前に足す）。
  if (currentIndex === plan.startIndex) return [`走り始める点: ${String(currentIndex + 1)} 番目のまま（選んだ点）`];
  return [`走り始める点: ${String(currentIndex + 1)} 番目 → ${String(plan.startIndex + 1)} 番目（選んだ点と同じ点）`];
}

function describeSeamWarnings(plan: ImportPlan): string[] {
  const warnings: string[] = [];
  const seam = plan.seam;
  if (seam && seam.gapMeters > largeSeamGapMeters) {
    warnings.push(`つなぎ目（${String(seam.beforeNumber)} 番目と ${String(seam.afterNumber)} 番目）が ${seam.gapMeters.toFixed(distanceDecimalPlaces)} m 離れています（${String(largeSeamGapMeters)} m より遠い）。間に点が無いまま、その間を走ります。`);
  }
  if (plan.demotedFinalNumber !== undefined) {
    warnings.push(`${String(plan.demotedFinalNumber)} 番目は最後の点の「通過」（lightnav では止まる）でしたが、足したあとは途中の点になり、止まらずに通過します。`);
  }
  return warnings;
}

/** 取り込みの確認の画面の中身。送信はしないことも書く。 */
export function describeImportConfirmation(input: ImportConfirmationInput): ConfirmRequest {
  const { plan, mode } = input;
  const seamLine = plan.seam ? [`つなぎ目: ${String(plan.seam.beforeNumber)} 番目と ${String(plan.seam.afterNumber)} 番目の距離: ${plan.seam.gapMeters.toFixed(distanceDecimalPlaces)} m`] : [];
  return {
    title: input.title,
    lines: [describeMerge(input), ...seamLine, ...describeStartChange(input.currentStart, plan, mode), "送信はしません。"],
    warnings: describeSeamWarnings(plan),
    confirmLabel: mode === "replace" ? "置き換える" : importModeLabels[mode],
  };
}
