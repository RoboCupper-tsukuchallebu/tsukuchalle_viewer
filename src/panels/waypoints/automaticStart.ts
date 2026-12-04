// 走り始める点を人が選んでいないときの、送るときの既定（Issue #45 の決定 4。ユーザー決定 2026-12-04）。
// ロボットの今の位置（map）に最も近い点を探し、次の点へ向かう向きにもう通り過ぎていれば次の点、まだなら、その点から走る。
import type { Waypoint } from "../../control/missionClient.ts";
import type { RobotPoseInMap } from "../3d/robotPose.ts";

const distanceDecimalPlaces = 2;

type PlanarPoint = Pick<Waypoint, "x" | "y">;

export type AutomaticStart = {
  /** 0 始まり。FollowWaypoints の start_index。 */
  startIndex: number;
  /** ロボットの位置が分かって決めたか。分からなければ 1 番目（startIndex = 0）から。 */
  isPoseKnown: boolean;
  /** 確認画面に出す、その番号にした理由。 */
  reason: string;
};

type NearestPoint = { index: number; distanceMeters: number };

/** 最も近い点。同じ距離なら番号の小さい点。points は空でないこと。 */
function findNearestPoint(points: readonly PlanarPoint[], robot: PlanarPoint): NearestPoint {
  let nearest: NearestPoint = { index: 0, distanceMeters: Number.POSITIVE_INFINITY };
  for (const [index, point] of points.entries()) {
    const distanceMeters = Math.hypot(point.x - robot.x, point.y - robot.y);
    if (distanceMeters < nearest.distanceMeters) nearest = { index, distanceMeters };
  }
  return nearest;
}

/** 点からロボットへの向きを、点から次の点への区間に射影して正なら、もう通り過ぎている。長さ 0 の区間は決められないので通り過ぎていないとする。 */
function hasPassed(point: PlanarPoint, nextPoint: PlanarPoint, robot: PlanarPoint): boolean {
  const projection = (robot.x - point.x) * (nextPoint.x - point.x) + (robot.y - point.y) * (nextPoint.y - point.y);
  return projection > 0;
}

export function chooseAutomaticStart(points: readonly PlanarPoint[], pose: RobotPoseInMap): AutomaticStart {
  if (!pose.isAvailable) {
    return { startIndex: 0, isPoseKnown: false, reason: `ロボットの位置が分からないため、1 番目から走ります（${pose.reason}）` };
  }
  if (points.length === 0) return { startIndex: 0, isPoseKnown: true, reason: "点がありません" };
  const nearest = findNearestPoint(points, pose);
  const nearestText = `ロボットに最も近い点は${nearest.index === points.length - 1 ? "最後の " : " "}${String(nearest.index + 1)} 番目（${nearest.distanceMeters.toFixed(distanceDecimalPlaces)} m）`;
  const nearestPoint = points[nearest.index];
  const nextPoint = points[nearest.index + 1];
  if (!nearestPoint || !nextPoint) {
    return { startIndex: nearest.index, isPoseKnown: true, reason: `${nearestText}のため、その点から走ります` };
  }
  if (hasPassed(nearestPoint, nextPoint, pose)) {
    return { startIndex: nearest.index + 1, isPoseKnown: true, reason: `${nearestText}で、次の点へ向かう向きにもう通り過ぎているため、${String(nearest.index + 2)} 番目から走ります` };
  }
  return { startIndex: nearest.index, isPoseKnown: true, reason: `${nearestText}で、まだ通り過ぎていないため、その点から走ります` };
}
