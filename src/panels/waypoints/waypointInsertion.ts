// 点と点の間への差し込み（Issue #53）。3D のクリックが既存の線分の近くなら、末尾に足さず、その線分の間に入れる。
import type { Waypoint } from "../../control/missionClient.ts";
import { waypointStore } from "../../store/waypointStore.ts";

/** 線分の近くとみなす距離（m。地面の上、map 座標の x・y）。 */
export const segmentInsertionDistanceMeters = 1.5;

type GroundPoint = { x: number; y: number };

/** 2 点の中点（「この後ろに差し込む」の位置）。 */
export function midpointOf(first: GroundPoint, second: GroundPoint): GroundPoint {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
}

/**
 * クリックに一番近い線分（i 番目の点から i+1 番目の点まで）の i を返す。近い線分が無ければ undefined（末尾に足す）。
 * 近いとは、クリックから線分へ下ろした垂線の足が線分の内側（両端を含まない）にあり、その長さが thresholdMeters 以下のこと。
 * 端点より外側のクリックは、線分の「間」ではなく先へ伸ばす操作なので、近くても差し込みにしない。
 * 同じ距離なら前の線分。長さ 0 の線分と、有限でない点を含む線分は数えない。
 */
export function findInsertionSegment(
  points: readonly GroundPoint[],
  click: GroundPoint,
  thresholdMeters: number = segmentInsertionDistanceMeters,
): number | undefined {
  let nearestIndex: number | undefined;
  let nearestDistance = Infinity;
  for (let index = 0; index + 1 < points.length; index++) {
    const start = points[index];
    const end = points[index + 1];
    if (!start || !end) continue;
    const directionX = end.x - start.x;
    const directionY = end.y - start.y;
    const lengthSquared = directionX * directionX + directionY * directionY;
    if (!(lengthSquared > 0) || !Number.isFinite(lengthSquared)) continue;
    const ratio = ((click.x - start.x) * directionX + (click.y - start.y) * directionY) / lengthSquared;
    if (!(ratio > 0 && ratio < 1)) continue;
    const distance = Math.hypot(click.x - (start.x + ratio * directionX), click.y - (start.y + ratio * directionY));
    if (distance <= thresholdMeters && distance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = distance;
    }
  }
  return nearestIndex;
}

/** 一覧の行の「この後ろに差し込む」を押せるか。次の点が無い（最後の点）なら押せない。 */
export function canInsertAfter(points: readonly Waypoint[], index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index + 1 < points.length;
}

/** 3D の地面のクリックを waypoint にする。既存の線分の近くならその間に差し込み、そうでなければ末尾に足す。 */
export function placeWaypointFromClick(click: GroundPoint): void {
  const segmentIndex = findInsertionSegment(waypointStore.get(), click);
  if (segmentIndex === undefined) waypointStore.add(click.x, click.y);
  else waypointStore.insertAt(segmentIndex + 1, click.x, click.y);
}
