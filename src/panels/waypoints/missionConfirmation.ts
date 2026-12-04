// 「mission に送信」の確認の画面。走り始める点（start_index。Issue #45）と、その決め方（自動か手で選んだか）、そこまでの距離・飛ばす点の数を出す。
import { staleThresholdMs, topicNames } from "../../config.ts";
import { requestConfirmation } from "../../control/confirmDialog.ts";
import { actionRoot, record, type createGoal, type Waypoint } from "../../control/missionClient.ts";
import { missionFeedback } from "../../control/missionResultText.ts";
import { describeBehaviorLines, describeFinalPassNotice } from "../../control/waypointArrival.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import { getRobotPoseInMap } from "../3d/viewApi.ts";
import type { AutomaticStart } from "./automaticStart.ts";
import { describeChangesFromSent } from "./sentChanges.ts";

const distanceDecimalPlaces = 2;

/** 「開始: 3 番目から（1〜2 番目の 2 点を飛ばします）」。番号は 1 始まり、startIndex は 0 始まり。 */
export function describeStart(startIndex: number): string {
  if (startIndex === 0) return "開始: 1 番目から（飛ばす点なし）";
  const skippedRange = startIndex === 1 ? "1 番目" : `1〜${String(startIndex)} 番目`;
  return `開始: ${String(startIndex + 1)} 番目から（${skippedRange}の ${String(startIndex)} 点を飛ばします）`;
}

/** 走り始める点の決め方。手で選んだ番号か、送るときに自動で決めた番号（Issue #45 の決定 4）か。 */
export type StartDecision = { isAutomatic: false } | ({ isAutomatic: true } & AutomaticStart);

/** 「開始の決め方: 自動。（理由）」または「開始の決め方: 手で選んだ番号」。 */
export function describeStartDecision(decision: StartDecision): string {
  return decision.isAutomatic ? `開始の決め方: 自動。${decision.reason}` : "開始の決め方: 手で選んだ番号";
}

/**
 * 自動で決めたとき、最も近い点とほぼ同じ距離に別の点があれば、その注意。
 * 往復・8 の字・周回など同じ場所を 2 度通るルートでは、別の周の点を選び、走り終えた区間を走り直すことがあるため。
 */
export function describeSimilarlyNearWarning(decision: StartDecision): string[] {
  if (!decision.isAutomatic || decision.similarlyNearPointNumbers.length === 0) return [];
  const numbersText = decision.similarlyNearPointNumbers.map((number) => `${String(number)} 番目`).join("・");
  return [
    `ロボットの近くに、ほぼ同じ距離の別の点（${numbersText}）があります。同じ場所を 2 度通るルートでは、別の周の点を選んでいるかもしれません。開始の番号を確かめ、違っていれば取り消して番号を選んでください。`,
  ];
}

function collectWarnings(context: PanelContext, startIndex: number, localization: unknown, decision: StartDecision): string[] {
  const currentIndex = missionFeedback(context.topicStore.get(`${actionRoot}/feedback`)?.value)["current_waypoint_index"];
  const currentText = typeof currentIndex === "number" ? `（現在 ${String(currentIndex + 1)} 番目）` : "";
  const warnings = [`実行中の mission ${currentText}は打ち切られ、新しい goal に置き換えられます（preempt）。`];
  if (decision.isAutomatic && !decision.isPoseKnown) warnings.push("ロボットの位置が分からないので、通過した点を飛ばせません。1 番目から走ります。必要なら番号を選んでください。");
  warnings.push(...describeSimilarlyNearWarning(decision));
  if (startIndex > 0) warnings.push(`途中の ${String(startIndex + 1)} 番目の点から走ります。それより前の ${String(startIndex)} 点には行きません。`);
  const localizationAge = context.topicStore.ageMs(topicNames.localizationStatus);
  if (localization !== 1 || localizationAge === undefined || localizationAge > staleThresholdMs.status) {
    warnings.push("自己位置が TRACKING ではないか、情報が古くなっています。");
  }
  return warnings;
}

/** 前回 mission へ受理された内容（点と走り始める点）。 */
export type SentMission = { points: readonly Waypoint[]; startIndex: number };

/** 前回送った走り始める点から変わっていれば、その一行。番号は 1 始まり。 */
export function describeStartChangeFromSent(sent: SentMission | undefined, startIndex: number): string[] {
  if (!sent || sent.startIndex === startIndex) return [];
  return [`走り始める点の変更: 前回 ${String(sent.startIndex + 1)} 番目 → 今回 ${String(startIndex + 1)} 番目`];
}

export function confirmMissionSend(
  goal: ReturnType<typeof createGoal>,
  current: readonly Waypoint[],
  sent: SentMission | undefined,
  context: PanelContext,
  decision: StartDecision,
): Promise<boolean> {
  const points = goal.goal.waypoints;
  const startIndex = goal.goal.start_index;
  const start = points[startIndex];
  const last = points.at(-1);
  if (!start || !last) return Promise.resolve(false);
  const pose = getRobotPoseInMap();
  const localization = record(context.topicStore.get(topicNames.localizationStatus)?.value)["state"];
  const startLabel = startIndex === 0 ? "最初" : `走り始める点（${String(startIndex + 1)} 番目）`;
  const distanceText = pose.isAvailable ? `${Math.hypot(start.x - pose.x, start.y - pose.y).toFixed(distanceDecimalPlaces)} m` : `不明（${pose.reason}）`;
  return requestConfirmation({ title: "waypoint の送信", lines: [
    `${String(points.length)} 件、map 座標`,
    describeStart(startIndex),
    describeStartDecision(decision),
    `${startLabel}: ${start.x.toFixed(distanceDecimalPlaces)}, ${start.y.toFixed(distanceDecimalPlaces)} / 最後: ${last.x.toFixed(distanceDecimalPlaces)}, ${last.y.toFixed(distanceDecimalPlaces)}`,
    `自己位置: ${localization === 1 ? "TRACKING" : "TRACKING 以外または不明"}`,
    `${startLabel}までの距離: ${distanceText}`,
    ...describeBehaviorLines(points, startIndex),
    ...[describeFinalPassNotice(points)].filter((notice) => notice !== undefined),
    ...describeChangesFromSent(sent?.points, current),
    ...describeStartChangeFromSent(sent, startIndex),
  ], warnings: collectWarnings(context, startIndex, localization, decision), confirmLabel: "送信" });
}
