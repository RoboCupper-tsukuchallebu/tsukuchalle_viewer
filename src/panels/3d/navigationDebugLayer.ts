// 走行のデバッグ表示の 3D の部分。/lightnav/pose の矢印、/cmd_vel の先の通り道とその場旋回の弧、回避の候補の線。
import { ArrowHelper, BufferGeometry, Group, Line, LineBasicMaterial, Vector3, type Object3D, type Scene } from "three";
import { setObjectTransform } from "./frameTransform.ts";
import {
  isInPlaceRotation, predictedPathPoints, predictedTurnRadians, readArcCandidates, readPoseStamped, readVelocityCommand,
  type PlanarPose,
} from "./navigationDebugData.ts";
import type { TransformTree } from "./transformTree.ts";

const drawHeight = 0.08;
const poseArrowLengthMeters = 1.0;
const poseArrowColor = 0xff8800;
const predictedPathColor = 0x00ff88;
const spinArcColor = 0xff00ff;
const spinArcRadiusMeters = 0.6;
const spinArcSegments = 48;
const feasibleArcColor = 0x00cc00;
const selectedArcColor = 0x00ffff;
const rejectedArcColor = 0xcc0000;

/** commandGroup と arcGroup には lineFrom で作った線だけを入れる。 */
function disposeLines(group: Group): void {
  for (const child of [...group.children]) {
    group.remove(child);
    const line = child as Line<BufferGeometry, LineBasicMaterial>;
    line.geometry.dispose();
    line.material.dispose();
  }
}

function lineFrom(points: Vector3[], color: number): Line<BufferGeometry, LineBasicMaterial> {
  return new Line(new BufferGeometry().setFromPoints(points), new LineBasicMaterial({ color }));
}

function spinArcPoints(turnRadians: number): Vector3[] {
  const points: Vector3[] = [];
  for (let segment = 0; segment <= spinArcSegments; segment++) {
    const angle = (turnRadians * segment) / spinArcSegments;
    points.push(new Vector3(spinArcRadiusMeters * Math.cos(angle), spinArcRadiusMeters * Math.sin(angle), drawHeight));
  }
  return points;
}

export function createNavigationDebugLayer(scene: Scene) {
  /** /lightnav/pose の frame（map）に置き、表示フレームへ TF で動かす。 */
  const poseFrameGroup = new Group();
  /** poseFrameGroup の中で、ロボットの位置と向きに置く（車体座標）。 */
  const robotGroup = new Group();
  const commandGroup = new Group();
  /** arc_candidates の frame（base_footprint）に置き、表示フレームへ TF で動かす。 */
  const arcGroup = new Group();
  poseFrameGroup.add(robotGroup);
  robotGroup.add(commandGroup);
  scene.add(poseFrameGroup, arcGroup);
  const arrow = new ArrowHelper(new Vector3(1, 0, 0), new Vector3(0, 0, drawHeight), poseArrowLengthMeters, poseArrowColor);
  robotGroup.add(arrow);
  let pose: PlanarPose | undefined;
  let arcFrame = "";

  function hideAll(): void {
    pose = undefined;
    arcFrame = "";
    poseFrameGroup.visible = false;
    arcGroup.visible = false;
    disposeLines(commandGroup);
    disposeLines(arcGroup);
  }
  hideAll();

  return {
    /** 読めれば true。 */
    updatePose(value: unknown): boolean {
      pose = readPoseStamped(value);
      if (!pose) return false;
      robotGroup.position.set(pose.x, pose.y, pose.z);
      robotGroup.rotation.set(0, 0, pose.yawRadians);
      return true;
    },
    updateCommand(value: unknown): boolean {
      disposeLines(commandGroup);
      const command = readVelocityCommand(value);
      if (!command) return false;
      const path = predictedPathPoints(command).map(([x, y]) => new Vector3(x, y, drawHeight));
      commandGroup.add(lineFrom(path, predictedPathColor));
      if (isInPlaceRotation(command)) commandGroup.add(lineFrom(spinArcPoints(predictedTurnRadians(command)), spinArcColor));
      return true;
    },
    updateArcCandidates(value: unknown): boolean {
      disposeLines(arcGroup);
      const candidates = readArcCandidates(value);
      if (!candidates) return false;
      arcFrame = candidates.frame;
      for (const line of candidates.lines) {
        const color = line.isSelected ? selectedArcColor : line.isFeasible ? feasibleArcColor : rejectedArcColor;
        arcGroup.add(lineFrom(line.points.map(([x, y, z]) => new Vector3(x, y, z + drawHeight)), color));
      }
      return true;
    },
    /** 表示フレームへの TF を当てる。TF が無いものは隠し、理由を返す。 */
    applyTransforms(transformTree: TransformTree, selectedFrame: string): string[] {
      const reasons: string[] = [];
      const apply = (object: Object3D, frame: string, label: string) => {
        if (!setObjectTransform(object, frame, selectedFrame, transformTree)) reasons.push(`${label}: ${frame} から ${selectedFrame} への TF がありません`);
      };
      if (pose) apply(poseFrameGroup, pose.frame, "ロボットの姿勢");
      else poseFrameGroup.visible = false;
      if (arcFrame && arcGroup.children.length > 0) apply(arcGroup, arcFrame, "回避の候補");
      else arcGroup.visible = false;
      return reasons;
    },
    clear: hideAll,
    dispose(): void {
      hideAll();
      arrow.dispose();
      scene.remove(poseFrameGroup, arcGroup);
    },
  };
}

export type NavigationDebugLayer = ReturnType<typeof createNavigationDebugLayer>;
