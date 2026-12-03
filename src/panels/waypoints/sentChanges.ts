import type { Waypoint } from "../../control/missionClient.ts";
import { behaviorKey, describeBehavior } from "../../control/waypointArrival.ts";

const maximumListedChanges = 8;

function pointText(point: Waypoint): string {
  const behavior = describeBehavior(point);
  return `(${point.x.toFixed(3)}, ${point.y.toFixed(3)}, 半径 ${point.arrival_radius_m.toFixed(2)}${behavior === "" ? "" : `、${behavior}`})`;
}

function isSamePoint(first: Waypoint, second: Waypoint): boolean {
  return first.x === second.x && first.y === second.y && first.arrival_radius_m === second.arrival_radius_m &&
    behaviorKey(first) === behaviorKey(second);
}

/**
 * 送信の確認画面に出す、前回送った（受理された）内容からの変更。番号は先頭を 1 とし、番号ごとに比べる。
 * 一度も送っていないときは、そのことを出す。
 */
export function describeChangesFromSent(sent: readonly Waypoint[] | undefined, current: readonly Waypoint[]): string[] {
  if (!sent) return ["前回送った内容: なし（このページを開いてから、まだ mission に送っていません）"];
  const changes: string[] = [];
  for (let index = 0; index < Math.max(sent.length, current.length); index += 1) {
    const before = sent[index];
    const after = current[index];
    if (before && after && !isSamePoint(before, after)) changes.push(`${index + 1} 番目: ${pointText(before)} → ${pointText(after)}`);
    else if (!before && after) changes.push(`${index + 1} 番目: 追加 ${pointText(after)}`);
    else if (before && !after) changes.push(`${index + 1} 番目: 削除（変更前 ${pointText(before)}）`);
  }
  if (changes.length === 0) return ["前回送った内容から変更: なし"];
  const listed = changes.slice(0, maximumListedChanges);
  const omitted = changes.length - listed.length;
  return [`前回送った内容から変更: ${changes.length} 件`, ...listed, ...(omitted > 0 ? [`ほか ${omitted} 件`] : [])];
}
