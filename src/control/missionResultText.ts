import { record } from "./missionClient.ts";

const statusLabels: Record<number, string> = {
  0: "不明", 1: "受理", 2: "実行中", 3: "取り消し中",
  4: "成功（SUCCEEDED）", 5: "取り消し（CANCELED）", 6: "中断（ABORTED）",
};

/** get_result の応答。foxglove_bridge のスキーマは平らで、status と Result の欄が同じ段に並ぶ（`result` という欄は無い）。 */
export function missionResultText(value: unknown): string {
  const response = record(value);
  const status = typeof response["status"] === "number" ? statusLabels[response["status"]] ?? "不明" : "不明";
  const success = response["success"] === true ? "成功" : response["success"] === false ? "失敗" : "不明";
  const message = typeof response["message"] === "string" ? response["message"] : "";
  const count = typeof response["reached_count"] === "number" ? response["reached_count"] : "不明";
  return `結果: ${status}、処理: ${success}、到達数: ${count}${message ? `、メッセージ: ${message}` : ""}`;
}

/**
 * feedback トピック（FollowWaypoints_FeedbackMessage）の Feedback の欄。
 * foxglove_bridge のスキーマは平らで、goal_id の後ろに Feedback の欄が並ぶ（`feedback` という欄は無い）。
 */
export function missionFeedback(value: unknown): Record<string, unknown> {
  return record(value);
}

/**
 * feedback の state（lightnav の mission_logic.MissionState）のうち、画面で意味を添えるもの。
 * ALIGNING は、到着した点で controller がその場で回って向き合わせをしている間の状態（lightnav の PR #132）。
 * 向きが合うまで回り続け、時間切れは無い。障害物で止まっていても ALIGNING のままで、理由は follow_state に出る。
 * MANUAL は手動区間（lightnav の PR #135）。mission は経路を出さず、人がパッドで動かす。X（resume_manual）で次の点へ自動に戻る。
 */
const stateDescriptions: Readonly<Record<string, string>> = {
  PAUSED: "一時停止中",
  WAITING: "到着した点で待機中",
  ALIGNING: "到着した点で向きを合わせています",
  MANUAL: "手動区間。パッドの X で自動に戻ります",
};

function describeState(state: string): string {
  const description = stateDescriptions[state];
  return description === undefined ? state : `${state}（${description}）`;
}

export function missionFeedbackText(value: unknown): string {
  const feedback = missionFeedback(value);
  const state = typeof feedback["state"] === "string" ? describeState(feedback["state"]) : "不明";
  const index = typeof feedback["current_waypoint_index"] === "number" ? feedback["current_waypoint_index"] : "不明";
  const distance = typeof feedback["distance_to_waypoint_m"] === "number" ? `${feedback["distance_to_waypoint_m"].toFixed(2)} m` : "不明";
  const blocked = feedback["is_blocked"] === true ? "あり" : feedback["is_blocked"] === false ? "なし" : "不明";
  return `状態: ${state}、waypoint 番号: ${index}、残り距離: ${distance}、障害物による停止: ${blocked}`;
}

export function missionStatusText(value: unknown): string {
  const statuses = record(value)["status_list"];
  if (!Array.isArray(statuses) || statuses.length === 0) return "goal の状態: なし";
  return `goal の状態: ${statuses.map((item: unknown) => {
    const status = record(item)["status"];
    return typeof status === "number" ? statusLabels[status] ?? "不明" : "不明";
  }).join("、")}`;
}
