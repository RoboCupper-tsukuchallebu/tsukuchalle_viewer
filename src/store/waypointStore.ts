import type { Waypoint } from "../control/missionClient.ts";

type WaypointBehaviorPatch = Partial<Pick<Waypoint, "arrival_action" | "wait_s" | "align_heading" | "heading_rad">>;

let points: Waypoint[] = [];
/**
 * 人が選んだ走り始める点の番号（0 始まり。FollowWaypoints の start_index）。選んでいなければ 0 で、送るときに自動で決める（automaticStart.ts）。
 * 一覧を変えても同じ点を指すようについていく（前の点を消す・並べ替え。並べ替えは人が選んだときだけで、選んでいなければ 0）。その点を消したときと、丸ごと置き換えたときは 0 に戻る。
 */
let startIndex = 0;
/**
 * 走り始める点を人が選んだか（Issue #45 の規則 A）。選んでいれば、前に足しても同じ点を指すように番号をずらす。
 * 選んでいなければ、前に足したとき・並べ替えたときも 0 のまま（送るときに「通過した点を自動で飛ばす」決め方で決める。Issue #45 の決定 4）。
 * 1 番目を選び直したときも「選んだ」とみなす。その点を消したとき・丸ごと置き換えたとき・範囲外で 0 に戻したときは、選んでいないに戻す。
 */
let isStartChosen = false;
const listeners = new Set<() => void>();

function isValidStartIndex(index: number, count: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < Math.max(count, 1);
}

function update(next: Waypoint[], nextStartIndex = startIndex, nextIsStartChosen = isStartChosen): void {
  const isValid = isValidStartIndex(nextStartIndex, next.length);
  points = next;
  startIndex = isValid ? nextStartIndex : 0;
  isStartChosen = isValid && nextIsStartChosen;
  listeners.forEach((listener) => { listener(); });
}

/** 前の点を消したら 1 つ前へ、その点を消したら 0 へ。 */
function startIndexAfterRemoval(removedIndex: number): number {
  if (removedIndex < startIndex) return startIndex - 1;
  return removedIndex === startIndex ? 0 : startIndex;
}

export const waypointStore = {
  get: (): readonly Waypoint[] => points,
  add: (x: number, y: number): void => {
    update([...points, { x, y, arrival_radius_m: 0 }]);
  },
  /**
   * index の位置（0 始まり。0〜点の数）に新しい点を入れる。到達半径は add と同じ 0、到着時の行動の欄は付けない（既定の通過）。
   * 走り始める点を人が選んでいれば、その点を指し続けるよう番号をずらす（規則 A）。選んでいなければ 0 のまま。
   */
  insertAt: (index: number, x: number, y: number): void => {
    if (!Number.isInteger(index) || index < 0 || index > points.length || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const next = [...points.slice(0, index), { x, y, arrival_radius_m: 0 }, ...points.slice(index)];
    update(next, isStartChosen && startIndex >= index ? startIndex + 1 : startIndex);
  },
  /** index の点とその次の点の中点に 1 点入れる。最後の点（次の点が無い）や範囲外は何もしない。 */
  insertAfter: (index: number): void => {
    const current = points[index];
    const following = points[index + 1];
    if (!current || !following) return;
    waypointStore.insertAt(index + 1, (current.x + following.x) / 2, (current.y + following.y) / 2);
  },
  remove: (index: number): void => {
    if (!points[index]) return;
    update(points.filter((_, pointIndex) => pointIndex !== index), startIndexAfterRemoval(index), isStartChosen && index !== startIndex);
  },
  move: (index: number, offset: number): void => {
    const target = index + offset;
    if (target < 0 || target >= points.length || !points[index]) return;
    const reordered = points.filter((_, pointIndex) => pointIndex !== index);
    // 選んだ点なら、番号の並びを同じように並べ替えて、その点がどこへ行ったかを求める。選んでいなければ 0（新しい 1 番目から。規則 A）。
    const order = points.map((_, pointIndex) => pointIndex).filter((pointIndex) => pointIndex !== index);
    const reorderedOrder = [...order.slice(0, target), index, ...order.slice(target)];
    const nextStartIndex = isStartChosen ? reorderedOrder.indexOf(startIndex) : 0;
    update([...reordered.slice(0, target), points[index], ...reordered.slice(target)], nextStartIndex);
  },
  /** 点の位置（map 座標）だけを変える。到達半径と順序はそのまま。 */
  setPosition: (index: number, x: number, y: number): void => {
    const current = points[index];
    if (!current || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (current.x === x && current.y === y) return;
    update(points.map((point, pointIndex) => pointIndex === index ? { ...point, x, y } : point));
  },
  radius: (index: number, value: number): void => {
    if (!points[index] || !Number.isFinite(value) || value < 0) return;
    update(points.map((point, pointIndex) => pointIndex === index ? { ...point, arrival_radius_m: value } : point));
  },
  /** 点の到着時の行動の欄（Issue #108）だけを変える。位置・到達半径・順序はそのまま。数は有限なものだけ受け付ける。 */
  setBehavior: (index: number, behavior: WaypointBehaviorPatch): void => {
    const current = points[index];
    if (!current) return;
    if ((behavior.wait_s !== undefined && !Number.isFinite(behavior.wait_s)) || (behavior.heading_rad !== undefined && !Number.isFinite(behavior.heading_rad))) return;
    update(points.map((point, pointIndex) => pointIndex === index ? { ...point, ...behavior } : point));
  },
  /**
   * 一覧を丸ごと置き換える。渡された配列と点は写して持つので、渡した側が後から書き換えても影響しない。
   * 走り始める点は nextStartIndex（範囲外なら 0 で、選んでいないに戻す）。省略すると 0。
   * nextIsStartChosen は、その点を人が選んだか（規則 A）。省略すると選んでいない。
   */
  replaceAll: (next: readonly Waypoint[], nextStartIndex = 0, nextIsStartChosen = false): void => {
    update(next.map((point) => ({ ...point })), nextStartIndex, nextIsStartChosen);
  },
  startIndex: (): number => startIndex,
  /** 走り始める点を人が選んだか（規則 A）。 */
  isStartChosen: (): boolean => isStartChosen,
  /** 走り始める点を選ぶ（人が選んだ印も付ける）。範囲外・整数でない番号は受け付けない（何も変えない）。 */
  setStartIndex: (index: number): void => {
    if (points.length === 0 || !isValidStartIndex(index, points.length)) return;
    if (index === startIndex && isStartChosen) return;
    update(points, index, true);
  },
  /** 人が選んだ印を外し、「自動」（送るときに通過した点を飛ばして決める）に戻す。番号は 0 にする。 */
  clearStartChoice: (): void => {
    if (!isStartChosen) return;
    update(points, 0, false);
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
