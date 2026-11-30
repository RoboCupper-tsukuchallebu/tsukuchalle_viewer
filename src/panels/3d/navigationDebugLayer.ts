// 走行のデバッグ表示の 3D の部分。/lightnav/pose の矢印、/cmd_vel の先の通り道とその場旋回の弧、回避の候補の線。
import { ArrowHelper, BufferGeometry, Group, Line, LineBasicMaterial, Quaternion, Vector3, type Object3D, type Scene } from "three";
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
/**
 * TF が引けないとき /lightnav/pose で代わりに置いてよい、車体のフレーム。
 * controller は /lightnav/pose と base_footprint の local_grid を組み合わせて判定するので、同じ重ね方になる。
 */
const robotBodyFrames = new Set(["base_footprint", "base_link"]);

export type Placement = "transform" | "pose" | "none";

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

export function placementReasons(label: string, placement: Placement, frame: string, selectedFrame: string): string[] {
  if (placement === "pose") return [`${label}: ${frame} の TF が無いので /lightnav/pose で置いています`];
  if (placement === "none") return [`${label}: ${frame} から ${selectedFrame} への TF がありません`];
  return [];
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

  /**
   * 車体のフレーム（frame）にある object を表示フレームへ置く。まず TF を使い、引けなければ
   * /lightnav/pose（pose の frame から表示フレームへの TF と合わせる）で置く。どちらでもなければ隠す。
   */
  function placeInRobotFrame(object: Object3D, frame: string, transformTree: TransformTree, selectedFrame: string): Placement {
    if (setObjectTransform(object, frame, selectedFrame, transformTree)) return "transform";
    if (!pose || !robotBodyFrames.has(frame)) return "none";
    const poseFrameTransform = transformTree.lookup(pose.frame, selectedFrame);
    if (!poseFrameTransform) return "none";
    const robotRotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), pose.yawRadians);
    object.position.set(pose.x, pose.y, pose.z).applyQuaternion(poseFrameTransform.rotation).add(poseFrameTransform.translation);
    object.quaternion.copy(poseFrameTransform.rotation).multiply(robotRotation);
    object.visible = true;
    return "pose";
  }

  return {
    placeInRobotFrame,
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
    /** 表示フレームへの TF を当てる。TF が無いものは隠し、理由を返す（pose で代わりに置いたときもそう書く）。 */
    applyTransforms(transformTree: TransformTree, selectedFrame: string): string[] {
      const reasons: string[] = [];
      if (pose && !setObjectTransform(poseFrameGroup, pose.frame, selectedFrame, transformTree)) {
        reasons.push(`ロボットの姿勢: ${pose.frame} から ${selectedFrame} への TF がありません`);
      }
      if (!pose) poseFrameGroup.visible = false;
      if (arcFrame && arcGroup.children.length > 0) {
        const placement = placeInRobotFrame(arcGroup, arcFrame, transformTree, selectedFrame);
        reasons.push(...placementReasons("回避の候補", placement, arcFrame, selectedFrame));
      } else {
        arcGroup.visible = false;
      }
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
