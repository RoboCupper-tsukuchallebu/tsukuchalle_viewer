// ゲームパッドで登録した waypoint（/lightnav/gamepad_waypoints の Path）を、Waypoints パネルの一覧の点にする。
// Path の読み方は 3D 側（gamepadWaypointLayer）と同じ extractPathPoints を使う。
import type { GamepadWaypointSnapshot } from "../../control/gamepadWaypointSource.ts";
import type { Waypoint } from "../../control/missionClient.ts";
import { extractPathPoints } from "../3d/pathLayer.ts";

/** Waypoints パネルの点は map 座標なので、取り込める Path の frame も map だけ。 */
const importableFrameId = "map";
/** 3D のクリックで足した点と同じ。0 は mission の既定の到達半径を使う。 */
const importedArrivalRadiusMeters = 0;

export type GamepadImportEvaluation =
  | { isReady: true; points: readonly Waypoint[] }
  | { isReady: false; reason: string };

/** 最後に受け取った Path（まだなら undefined）が取り込めるかを調べる。取り込めないときは、画面に出す理由を返す。 */
export function evaluateGamepadImport(value: unknown): GamepadImportEvaluation {
  if (value === undefined) {
    return { isReady: false, reason: "ゲームパッドの waypoint をまだ受け取っていません。" };
  }
  const extracted = extractPathPoints(value);
  if (!extracted) {
    return { isReady: false, reason: "ゲームパッドの waypoint の形式を読めません。" };
  }
  if (extracted.points.length === 0) {
    return { isReady: false, reason: "ゲームパッドの点が 0 個です。" };
  }
  if (extracted.frame !== importableFrameId) {
    return { isReady: false, reason: `Path の frame が ${importableFrameId} ではない（${extracted.frame}）ため、取り込めません。` };
  }
  return {
    isReady: true,
    points: extracted.points.map((point) => ({ x: point.x, y: point.y, arrival_radius_m: importedArrivalRadiusMeters })),
  };
}

/** 取得元の今の状態から、取り込めるかを調べる。サービスが止まっているときは、値があっても取り込めない。 */
export function evaluateGamepadSnapshot(snapshot: GamepadWaypointSnapshot): GamepadImportEvaluation {
  if (snapshot.isServiceStopped) {
    return { isReady: false, reason: "ゲームパッドの waypoint のサービスが止まっています（トピックが無くなりました）。" };
  }
  return evaluateGamepadImport(snapshot.latest?.value);
}

const millisecondsPerSecond = 1000;

/** 「n 点・○秒前に受信」。古さを画面で見えるようにする。未受信なら空。 */
export function describeReceived(latest: GamepadWaypointSnapshot["latest"], nowMs: number): string {
  if (latest === undefined) return "";
  const extracted = extractPathPoints(latest.value);
  const seconds = Math.max(0, Math.floor((nowMs - latest.receivedAtMs) / millisecondsPerSecond));
  const subject = extracted ? `${extracted.points.length} 点` : "形式を読めない値";
  return `${subject}・${seconds} 秒前に受信`;
}
