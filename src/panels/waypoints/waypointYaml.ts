// 一覧の点を、lightnav の send_waypoints が読む YAML に書く（lightnav_mission の waypoint_files.py の形）。
// 欄は frame_id: map と waypoints の x・y・arrival_radius_m だけ。YAML の最上位の欄の名前は `waypoints`（Issue #39 の本文の `points` は誤り）。
import type { Waypoint } from "../../control/missionClient.ts";

const frameId = "map";
/** µm の単位。PyYAML は `1e-7` のような小数点の無い指数表記を文字列として読むので、必ず小数点つきの固定の桁で書く。 */
const decimalPlaces = 6;
/** toFixed が指数表記を返さない範囲（1e21 未満）よりずっと小さく、地図の座標としては届かない大きさ。 */
const maximumMagnitude = 1e15;

function formatNumber(value: number, fieldName: string): string {
  if (!Number.isFinite(value) || Math.abs(value) >= maximumMagnitude) {
    throw new Error(`${fieldName} は有限で、絶対値が ${maximumMagnitude} 未満の数でなければ保存できません: ${value}`);
  }
  const text = value.toFixed(decimalPlaces);
  return text === `-${(0).toFixed(decimalPlaces)}` ? (0).toFixed(decimalPlaces) : text;
}

/** 0 点や有限でない値は、読み込む側（send_waypoints）が拒むので、書かずに Error を投げる。 */
export function formatWaypointsYaml(points: readonly Waypoint[]): string {
  if (points.length === 0) throw new Error("waypoint が 1 点以上ないと保存できません");
  const lines = [`frame_id: ${frameId}`, "waypoints:"];
  points.forEach((point, index) => {
    const label = `${index + 1} 番目の点`;
    lines.push(
      `- x: ${formatNumber(point.x, `${label}の x`)}`,
      `  y: ${formatNumber(point.y, `${label}の y`)}`,
      `  arrival_radius_m: ${formatNumber(point.arrival_radius_m, `${label}の arrival_radius_m`)}`,
    );
  });
  return `${lines.join("\n")}\n`;
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** ロボット側の gamepad_<UTC の日付>_<時刻>.yaml と同じ並びの名前（UTC）。 */
export function waypointFileName(moment: Date): string {
  const date = `${moment.getUTCFullYear()}${twoDigits(moment.getUTCMonth() + 1)}${twoDigits(moment.getUTCDate())}`;
  const time = `${twoDigits(moment.getUTCHours())}${twoDigits(moment.getUTCMinutes())}${twoDigits(moment.getUTCSeconds())}`;
  return `waypoints_${date}_${time}.yaml`;
}
