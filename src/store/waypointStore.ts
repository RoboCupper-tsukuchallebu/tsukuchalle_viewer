import type { Waypoint } from "../control/missionClient.ts";

let points: Waypoint[] = [];
const listeners = new Set<() => void>();

function update(next: Waypoint[]): void {
  points = next;
  listeners.forEach((listener) => { listener(); });
}

export const waypointStore = {
  get: (): readonly Waypoint[] => points,
  add: (x: number, y: number): void => {
    update([...points, { x, y, arrival_radius_m: 0 }]);
  },
  remove: (index: number): void => {
    update(points.filter((_, pointIndex) => pointIndex !== index));
  },
  move: (index: number, offset: number): void => {
    const target = index + offset;
    if (target < 0 || target >= points.length || !points[index]) return;
    const reordered = points.filter((_, pointIndex) => pointIndex !== index);
    update([...reordered.slice(0, target), points[index], ...reordered.slice(target)]);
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
  /** 一覧を丸ごと置き換える。渡された配列と点は写して持つので、渡した側が後から書き換えても影響しない。 */
  replaceAll: (next: readonly Waypoint[]): void => {
    update(next.map((point) => ({ ...point })));
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
