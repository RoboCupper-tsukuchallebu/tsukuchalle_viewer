import { Group, type Object3D } from "three";
import type { RobotPoseInMap } from "./robotPose.ts";
import type { GroundClickResult } from "./groundClick.ts";

type GroundPoint = { x: number; y: number };
const accepted = new Set<(point: GroundPoint) => void>();
const rejected = new Set<(reason: string) => void>();
const overlays = new Set<Object3D>();
let scene: Group | undefined;
let poseProvider: (() => RobotPoseInMap) | undefined;

export function onGroundClick(listener: (point: GroundPoint) => void): () => void {
  accepted.add(listener);
  return () => {
    accepted.delete(listener);
  };
}

export function onGroundClickRejected(listener: (reason: string) => void): () => void {
  rejected.add(listener);
  return () => {
    rejected.delete(listener);
  };
}

/** map 座標で配置する。表示フレームへの TF が無いときは隠れる。 */
export function addOverlay(object: Object3D): () => void {
  overlays.add(object);
  scene?.add(object);
  return () => {
    overlays.delete(object);
    object.removeFromParent();
  };
}

/** パネルの寿命と独立して登録したオーバーレイを付け替える。 */
export function attachOverlays(group: Group): () => void {
  scene = group;
  overlays.forEach((object) => group.add(object));
  return () => {
    if (scene === group) {
      scene = undefined;
    }
    overlays.forEach((object) => {
      if (object.parent === group) {
        group.remove(object);
      }
    });
  };
}

export function notifyGroundClick(result: GroundClickResult): void {
  if (result.isPlaceable) {
    accepted.forEach((listener) => {
      listener({ x: result.x, y: result.y });
    });
  } else {
    rejected.forEach((listener) => {
      listener(result.reason);
    });
  }
}

export function registerRobotPoseProvider(provider: () => RobotPoseInMap): () => void {
  const previousProvider = poseProvider;
  poseProvider = provider;
  return () => {
    if (poseProvider === provider) {
      poseProvider = previousProvider;
    }
  };
}

export function getRobotPoseInMap(): RobotPoseInMap {
  return poseProvider?.() ?? { isAvailable: false, reason: "3D パネルが開かれていません" };
}

/** 3D の上でつかんで動かせる点（map 座標）。高さはロボットの高さに合わせる。 */
export type DragHandle = { x: number; y: number; radiusMeters: number };

/** つかめる点を持つパネルが、3D のドラッグ操作に渡す窓口。 */
export type DragHandleOwner = {
  handles: () => readonly DragHandle[];
  /** ドラッグ中、点が動くたびに呼ぶ（保存はしない。表示だけ動かす）。 */
  onPreview: (index: number, point: GroundPoint) => void;
  /** 離した時点で 1 回だけ呼ぶ。 */
  onCommit: (index: number, point: GroundPoint) => void;
  /** Escape・pointercancel・解除で、ドラッグ中の表示を元に戻す。 */
  onCancel: (index: number) => void;
};
let dragHandleOwner: DragHandleOwner | undefined;

export function registerDragHandles(owner: DragHandleOwner): () => void {
  const previousOwner = dragHandleOwner;
  dragHandleOwner = owner;
  return () => {
    if (dragHandleOwner === owner) {
      dragHandleOwner = previousOwner;
    }
  };
}

export function getDragHandles(): DragHandleOwner | undefined {
  return dragHandleOwner;
}
