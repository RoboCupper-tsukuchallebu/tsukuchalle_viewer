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

/** 3D の上でクリックとドラッグから決めた初期位置の候補（map 座標）。 */
export type InitialPosePick = {
  x: number;
  y: number;
  /** ラジアン。押しただけでまだ向きを決めていないときは undefined（入力済みの yaw はそのまま残す）。 */
  yawRadians: number | undefined;
  /** 地図の点群から決めた高さ。点群が無い・近くに点が無いときは undefined。 */
  groundHeight: number | undefined;
};
const pickListeners = new Set<(pick: InitialPosePick) => void>();
const modeListeners = new Set<(isActive: boolean) => void>();
let isInitialPoseModeActive = false;
let mapHeightProvider: ((x: number, y: number) => number | undefined) | undefined;
let lastKnownRobotHeight: { z: number; frame: string } | undefined;

/** 初期位置の設定モード。中は 3D のクリックを waypoint に流さず、ドラッグでカメラを回さない。 */
export function setInitialPoseMode(isActive: boolean): void {
  if (isInitialPoseModeActive === isActive) return;
  isInitialPoseModeActive = isActive;
  modeListeners.forEach((listener) => { listener(isActive); });
}

export function isInitialPoseMode(): boolean {
  return isInitialPoseModeActive;
}

export function onInitialPoseModeChange(listener: (isActive: boolean) => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export function onInitialPosePick(listener: (pick: InitialPosePick) => void): () => void {
  pickListeners.add(listener);
  return () => {
    pickListeners.delete(listener);
  };
}

export function notifyInitialPosePick(pick: InitialPosePick): void {
  pickListeners.forEach((listener) => { listener(pick); });
}

/** 地図の点群から (x, y) の近くの地面の高さ（map 座標）を求める関数を登録する。 */
export function registerMapHeightProvider(provider: (x: number, y: number) => number | undefined): () => void {
  mapHeightProvider = provider;
  return () => {
    if (mapHeightProvider === provider) mapHeightProvider = undefined;
  };
}

export function getMapHeightAt(x: number, y: number): number | undefined {
  return mapHeightProvider?.(x, y);
}

/** map から見た車体（base_footprint、無ければ base_link）の z が最後に取れたもの。TF が途切れた（INITIALIZING）あとの予備に使う。 */
export function rememberRobotHeight(height: { z: number; frame: string }): void {
  lastKnownRobotHeight = height;
}

export function getLastKnownRobotHeight(): { z: number; frame: string } | undefined {
  return lastKnownRobotHeight;
}

/** 3D の上でつかんで動かせる点（map 座標）。 */
export type DragHandle = {
  x: number;
  y: number;
  radiusMeters: number;
  /** 点を描いている高さ（map 座標の z）。当たり判定は、見えている点と同じ高さで行う。 */
  height: number;
  /** つかんだ点と同じ点かを確かめる目印。一覧が変わって同じ番号が別の点になったら、確定せず取り消す。 */
  token: object;
};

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

/** 上から見る表示（正射影、Issue #48）。初期位置のモードに入ると自動で入り、出ると戻る。waypoint の編集でも手で切り替えられる。 */
const topDownListeners = new Set<(isActive: boolean) => void>();
let isTopDownViewActive = false;

export function setTopDownView(isActive: boolean): void {
  if (isTopDownViewActive === isActive) return;
  isTopDownViewActive = isActive;
  topDownListeners.forEach((listener) => { listener(isActive); });
}

export function isTopDownView(): boolean {
  return isTopDownViewActive;
}

export function onTopDownViewChange(listener: (isActive: boolean) => void): () => void {
  topDownListeners.add(listener);
  return () => {
    topDownListeners.delete(listener);
  };
}
