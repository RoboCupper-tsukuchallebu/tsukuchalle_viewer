import { staleThresholdMs, topicNames } from "../../config.ts";
import { actionRoot } from "../../control/missionClient.ts";
import type { TopicStore } from "../../store/topicStore.ts";

const initializingState = 0;
/** mission が走っている feedback の state。PAUSED は止まっているので含めない。 */
const runningMissionStates = ["FOLLOWING", "PLANNING"];

function valueOf(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

/**
 * mission が走っていると見なせる残りの時間（ミリ秒）。走っていなければ undefined。
 * feedback が古い（受信から status の閾値を超えた）ときは走っているとみなさない。mission が終わると feedback は止まるので、
 * 最後の feedback からこの時間が過ぎたら描き直す必要がある。
 */
export function missionRunningRemainingMs(topicStore: TopicStore): number | undefined {
  const state = valueOf(topicStore.get(`${actionRoot}/feedback`)?.value, "state");
  const age = topicStore.ageMs(`${actionRoot}/feedback`);
  if (typeof state !== "string" || !runningMissionStates.includes(state) || age === undefined || age > staleThresholdMs.status) return undefined;
  return staleThresholdMs.status - age;
}

export function isMissionRunning(topicStore: TopicStore): boolean {
  return missionRunningRemainingMs(topicStore) !== undefined;
}

/** 送れない理由。送れるなら undefined。 */
export function findSendBlocker(topicStore: TopicStore): string | undefined {
  return isMissionRunning(topicStore) ? "mission が走行中です。先に mission を一時停止・停止してください" : undefined;
}

/** 確認画面に出す警告。INITIALIZING 以外では、受け付けると今の推定が消える。 */
export function resetWarnings(topicStore: TopicStore): string[] {
  const state = valueOf(topicStore.get(topicNames.localizationStatus)?.value, "state");
  if (state === undefined || state === initializingState) return [];
  return ["自己位置は INITIALIZING ではありません。初期位置を入れると位置推定がリセットされ、odom が一時止まります。"];
}

export type SendConditions = {
  isWriteEnabled: boolean;
  isWritingConnected: boolean;
  /** 入力が不正なときの理由。正しければ undefined。 */
  inputProblem: string | undefined;
  isSending: boolean;
  missionBlocker: string | undefined;
};

/** 送信ボタンが押せない理由を、すべて文にして返す（空なら押せる）。ボタンの近くに出す。 */
export function sendBlockReasons(conditions: SendConditions): string[] {
  const reasons: string[] = [];
  if (!conditions.isWriteEnabled) reasons.push("書き込みのスイッチがオフです（上部バーで有効にしてください）");
  if (!conditions.isWritingConnected) reasons.push("書き込み用の接続がありません");
  if (conditions.inputProblem !== undefined) reasons.push(conditions.inputProblem);
  if (conditions.missionBlocker !== undefined) reasons.push(conditions.missionBlocker);
  if (conditions.isSending) reasons.push("送信中です");
  return reasons;
}
