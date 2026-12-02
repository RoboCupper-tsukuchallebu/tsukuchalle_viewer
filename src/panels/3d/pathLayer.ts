import { Vector3 } from "three";
import { isRecord, isVector } from "./valueGuards.ts";

export function extractPathPoints(value: unknown): { frame: string; points: Vector3[] } | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const candidate = "path" in value ? value.path : value;
  if (
    !isRecord(candidate) ||
    !isRecord(candidate.header) ||
    typeof candidate.header.frame_id !== "string" ||
    !Array.isArray(candidate.poses)
  ) {
    return undefined;
  }
  const points: Vector3[] = [];
  for (const poseEntry of candidate.poses) {
    if (!isRecord(poseEntry) || !isRecord(poseEntry.pose) || !isVector(poseEntry.pose.position)) {
      return undefined;
    }
    const position = poseEntry.pose.position;
    points.push(new Vector3(position.x, position.y, position.z));
  }
  return { frame: candidate.header.frame_id, points };
}

import { BufferGeometry, Line, LineBasicMaterial, Points, PointsMaterial, type Scene } from "three";
import { pathLayers, type PathLayerId } from "./layers.ts";
import { waypointPoseIndices } from "./navigationDebugData.ts";

/** 経路の上の waypoint の印（画面上の大きさ、ピクセル）と色。 */
const waypointMarkerSizePixels = 10;
const waypointMarkerColor = 0xff44ff;

/** PathWithId の waypoint_indices が指す点に印を置く。経路の線の子にするので、同じ TF で動く。 */
function createWaypointMarkers(value: unknown, points: Vector3[]): Points<BufferGeometry, PointsMaterial> | undefined {
  const indices = waypointPoseIndices(value, points.length);
  if (indices.length === 0) return undefined;
  const markerPoints = indices.map((index) => points[index]).filter((point): point is Vector3 => point !== undefined);
  return new Points(
    new BufferGeometry().setFromPoints(markerPoints),
    new PointsMaterial({ color: waypointMarkerColor, size: waypointMarkerSizePixels, sizeAttenuation: false }),
  );
}

export function createPathLayer(scene: Scene, report: (key: string, reason: string) => void) {
  const paths = new Map<PathLayerId, { frame: string; line: Line<BufferGeometry, LineBasicMaterial> }>();
  function remove(id: PathLayerId): void {
    const previousLine = paths.get(id);
    if (!previousLine) {
      return;
    }
    scene.remove(previousLine.line);
    previousLine.line.geometry.dispose();
    previousLine.line.material.dispose();
    // 子は createWaypointMarkers の印だけ。
    previousLine.line.children.forEach((child) => {
      const markers = child as Points<BufferGeometry, PointsMaterial>;
      markers.geometry.dispose();
      markers.material.dispose();
    });
    paths.delete(id);
  }
  return {
    paths,
    update(id: PathLayerId, value: unknown): boolean {
      const extracted = extractPathPoints(value);
      if (!extracted) {
        report(id, `${pathLayers[id].label}: 経路の形式を読めません`);
        return false;
      }
      remove(id);
      const line = new Line(
        new BufferGeometry().setFromPoints(extracted.points),
        new LineBasicMaterial({ color: pathLayers[id].color }),
      );
      const markers = createWaypointMarkers(value, extracted.points);
      if (markers) line.add(markers);
      paths.set(id, { frame: extracted.frame, line });
      scene.add(line);
      report(id, "");
      return true;
    },
    remove,
  };
}
