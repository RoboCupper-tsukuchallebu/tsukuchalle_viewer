// 走り始める点を人が選んでいないときの、送るときの既定（Issue #45 の決定 4。ユーザー決定 2026-12-04）。
// ロボットの今の位置（map）に最も近い点を探し、その点をもう通り過ぎていれば次の点、まだなら、その点から走る。
// 「通り過ぎた」は、出ていく区間（その点→次の点）の向きにロボットがその点より先にいて、さらに次のどちらかのとき。
//   - 入ってくる区間（前の点→その点）の向きにも、その点より先にいる。
//   - 入ってくる区間より出ていく区間のほうが、passedCornerMarginMeters を超えて近い（90° 以上曲がる角を曲がり終えたとき）。
// 出ていく区間だけで決めると、曲がり角・折り返しの手前にいるのに通り過ぎたとみなし、角の点を飛ばす（PR #47 のレビュー high）。
// 入ってくる区間の向きだけを足すと、90° 以上曲がる角を曲がり終えた後も、出ていく区間の前半では角へ戻る（PR #47 のレビュー medium）。
import type { Waypoint } from "../../control/missionClient.ts";
import type { RobotPoseInMap } from "../3d/robotPose.ts";

const distanceDecimalPlaces = 2;
/**
 * 最も近い点との距離の差がこれ以下なら「ほぼ同じ距離」とみなし、同じ場所を 2 度通るルートの注意を出す。
 * ルートに沿った道のりが、ロボットを経由した距離よりこれ以上長いときだけ「遠回り」とみなす（一本道で出さないため）。
 */
export const similarDistanceMarginMeters = 1;

/**
 * 90° 以上曲がる角で、入ってくる区間の向きにはまだ角より手前にいるとき、出ていく区間のほうがこれを超えて近ければ「曲がり終えた」とみなす。
 * 幅の狭い折り返しでは 2 つの区間が近いので、どちらの区間の上にいるか位置だけでは決められない。差が小さいうちは飛ばさない側に倒す。
 * 仕様に無い値（PR #47 で決めた仮の値。ユーザーの確認待ち）。
 */
export const passedCornerMarginMeters = 1;

type PlanarPoint = Pick<Waypoint, "x" | "y">;

export type AutomaticStart = {
  /** 0 始まり。FollowWaypoints の start_index。 */
  startIndex: number;
  /** ロボットの位置が分かって決めたか。分からなければ 1 番目（startIndex = 0）から。 */
  isPoseKnown: boolean;
  /** 確認画面に出す、その番号にした理由。 */
  reason: string;
  /**
   * 最も近い点とほぼ同じ距離にあり、ルートに沿うと遠回りになる別の点の番号（1 始まり）。
   * 往復・8 の字・周回など同じ場所を 2 度通るルートでは、別の周の点を選んでいるかもしれないため、確認画面の注意に出す。
   */
  similarlyNearPointNumbers: readonly number[];
};

type NearestPoint = { index: number; distanceMeters: number };

function distanceBetween(point: PlanarPoint, robot: PlanarPoint): number {
  return Math.hypot(point.x - robot.x, point.y - robot.y);
}

/** 最も近い点。同じ距離なら番号の小さい点。points は空でないこと。 */
function findNearestPoint(points: readonly PlanarPoint[], robot: PlanarPoint): NearestPoint {
  let nearest: NearestPoint = { index: 0, distanceMeters: Number.POSITIVE_INFINITY };
  for (const [index, point] of points.entries()) {
    const distanceMeters = distanceBetween(point, robot);
    if (distanceMeters < nearest.distanceMeters) nearest = { index, distanceMeters };
  }
  return nearest;
}

/** ルートに沿って、点 fromIndex から点 toIndex までの道のり（区間の長さの和）。 */
function routeLengthBetween(points: readonly PlanarPoint[], fromIndex: number, toIndex: number): number {
  const firstIndex = Math.min(fromIndex, toIndex);
  const lastIndex = Math.max(fromIndex, toIndex);
  let lengthMeters = 0;
  for (let index = firstIndex; index < lastIndex; index += 1) {
    const point = points[index];
    const nextPoint = points[index + 1];
    if (point && nextPoint) lengthMeters += distanceBetween(point, nextPoint);
  }
  return lengthMeters;
}

/**
 * 最も近い点とほぼ同じ距離にあり、しかもルートに沿うと遠回りになる（いったん離れて戻ってくる）点の番号（1 始まり）。
 * ロボットの前後を素直に通る一本道なら、2 点の間の道のりはロボットを経由した距離（d_i + d_j）とほぼ同じなので出さない。
 * 往復・8 の字・周回では道のりがそれより十分長いので出す。
 */
function findSimilarlyNearPointNumbers(points: readonly PlanarPoint[], robot: PlanarPoint, nearest: NearestPoint): number[] {
  return points.flatMap((point, index) => {
    const distanceMeters = distanceBetween(point, robot);
    const isSimilarDistance = distanceMeters - nearest.distanceMeters <= similarDistanceMarginMeters;
    const isDetour = routeLengthBetween(points, nearest.index, index) > nearest.distanceMeters + distanceMeters + similarDistanceMarginMeters;
    return isSimilarDistance && isDetour ? [index + 1] : [];
  });
}

/** 点からロボットへの向きを、区間の向きに射影した値が正なら、ロボットはその向きに点より先にいる。長さ 0 の区間は 0 になる。 */
function isAheadAlong(point: PlanarPoint, segmentFrom: PlanarPoint, segmentTo: PlanarPoint, robot: PlanarPoint): boolean {
  const projection = (robot.x - point.x) * (segmentTo.x - segmentFrom.x) + (robot.y - point.y) * (segmentTo.y - segmentFrom.y);
  return projection > 0;
}

/** ロボットから区間（線分。端で止める）までの距離。長さ 0 の区間は端の点までの距離。 */
function distanceToSegment(segmentFrom: PlanarPoint, segmentTo: PlanarPoint, robot: PlanarPoint): number {
  const segmentX = segmentTo.x - segmentFrom.x;
  const segmentY = segmentTo.y - segmentFrom.y;
  const squaredLength = segmentX * segmentX + segmentY * segmentY;
  if (squaredLength === 0) return distanceBetween(segmentFrom, robot);
  const unclampedRatio = ((robot.x - segmentFrom.x) * segmentX + (robot.y - segmentFrom.y) * segmentY) / squaredLength;
  const ratio = Math.min(Math.max(unclampedRatio, 0), 1);
  return distanceBetween({ x: segmentFrom.x + ratio * segmentX, y: segmentFrom.y + ratio * segmentY }, robot);
}

/** 入ってくる区間より出ていく区間のほうが、passedCornerMarginMeters を超えて近いか（90° 以上曲がる角を曲がり終えた）。 */
function isClearlyOnOutgoingSegment(previousPoint: PlanarPoint, point: PlanarPoint, nextPoint: PlanarPoint, robot: PlanarPoint): boolean {
  const incomingDistanceMeters = distanceToSegment(previousPoint, point, robot);
  const outgoingDistanceMeters = distanceToSegment(point, nextPoint, robot);
  return incomingDistanceMeters - outgoingDistanceMeters > passedCornerMarginMeters;
}

/**
 * もう通り過ぎているか。出ていく区間の向きにロボットが点より先にいて、入ってくる区間の向きにも先にいるか、
 * 出ていく区間のほうがはっきり近ければ通り過ぎた。
 * 1 番目の点には入ってくる区間が無いので、出ていく区間だけで決める。長さ 0 の出ていく区間は決められないので、通り過ぎていないとする。
 */
function hasPassed(previousPoint: PlanarPoint | undefined, point: PlanarPoint, nextPoint: PlanarPoint, robot: PlanarPoint): boolean {
  const isAheadOfOutgoing = isAheadAlong(point, point, nextPoint, robot);
  if (!isAheadOfOutgoing || !previousPoint) return isAheadOfOutgoing;
  return isAheadAlong(point, previousPoint, point, robot) || isClearlyOnOutgoingSegment(previousPoint, point, nextPoint, robot);
}

export function chooseAutomaticStart(points: readonly PlanarPoint[], pose: RobotPoseInMap): AutomaticStart {
  if (!pose.isAvailable) {
    return { startIndex: 0, isPoseKnown: false, reason: `ロボットの位置が分からないため、1 番目から走ります（${pose.reason}）`, similarlyNearPointNumbers: [] };
  }
  if (points.length === 0) return { startIndex: 0, isPoseKnown: true, reason: "点がありません", similarlyNearPointNumbers: [] };
  const nearest = findNearestPoint(points, pose);
  const similarlyNearPointNumbers = findSimilarlyNearPointNumbers(points, pose, nearest);
  const nearestText = `ロボットに最も近い点は${nearest.index === points.length - 1 ? "最後の " : " "}${String(nearest.index + 1)} 番目（${nearest.distanceMeters.toFixed(distanceDecimalPlaces)} m）`;
  const nearestPoint = points[nearest.index];
  const nextPoint = points[nearest.index + 1];
  if (!nearestPoint || !nextPoint) {
    return { startIndex: nearest.index, isPoseKnown: true, reason: `${nearestText}のため、その点から走ります`, similarlyNearPointNumbers };
  }
  if (hasPassed(points[nearest.index - 1], nearestPoint, nextPoint, pose)) {
    return {
      startIndex: nearest.index + 1,
      isPoseKnown: true,
      reason: `${nearestText}で、もう通り過ぎているため、${String(nearest.index + 2)} 番目から走ります`,
      similarlyNearPointNumbers,
    };
  }
  return { startIndex: nearest.index, isPoseKnown: true, reason: `${nearestText}で、まだ通り過ぎていないため、その点から走ります`, similarlyNearPointNumbers };
}
