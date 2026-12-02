import { Raycaster, Vector2, Vector3, type Object3D, type PerspectiveCamera } from "three";
import { frameNames } from "../../config.ts";
import { groundClick } from "./groundClick.ts";
import type { TransformTree } from "./transformTree.ts";
import { dragThresholdPixels } from "./pointerThresholds.ts";
import { getDragHandles, isInitialPoseMode, type DragHandle, type DragHandleOwner } from "./viewApi.ts";

/** 点をつかめる最小の半径（ピクセル）。画面上で点が小さくても、指で押せる大きさにする。 */
export const minimumGrabRadiusPixels = { mouse: 12, touch: 24 } as const;

type PixelPoint = { x: number; y: number };
type CanvasRectangle = Pick<DOMRect, "left" | "top" | "width" | "height">;
type ActiveDrag = {
  owner: DragHandleOwner;
  index: number;
  pointerId: number;
  start: PixelPoint;
  /** つかんだ点の中心と、押した地面の点とのずれ（map 座標）。ドラッグ中、このずれを保って点が跳ばないようにする。 */
  offset: { x: number; y: number };
  isDragging: boolean;
  lastPoint: { x: number; y: number } | undefined;
  wasControlsEnabled: boolean;
};

function toPixels(world: Vector3, camera: PerspectiveCamera, rectangle: CanvasRectangle): PixelPoint | undefined {
  const normalized = world.clone().project(camera);
  if (normalized.z < -1 || normalized.z > 1) return undefined;
  return {
    x: rectangle.left + ((normalized.x + 1) / 2) * rectangle.width,
    y: rectangle.top + ((1 - normalized.y) / 2) * rectangle.height,
  };
}

/** 押した位置に最も近い、つかめる点の番号。点の画面上の半径か最小の半径の大きい方の内側にあるものだけを対象にする。 */
export function pickHandle(
  handles: readonly DragHandle[],
  overlayGroup: Object3D,
  camera: PerspectiveCamera,
  rectangle: CanvasRectangle,
  handleHeight: number,
  pointer: PixelPoint,
  minimumRadiusPixels: number,
): number | undefined {
  camera.updateMatrixWorld();
  overlayGroup.updateWorldMatrix(true, false);
  const cameraRight = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  let nearest: { index: number; distance: number } | undefined;
  for (const [index, handle] of handles.entries()) {
    const center = overlayGroup.localToWorld(new Vector3(handle.x, handle.y, handleHeight));
    const centerPixels = toPixels(center, camera, rectangle);
    const edgePixels = toPixels(center.clone().addScaledVector(cameraRight, handle.radiusMeters), camera, rectangle);
    if (!centerPixels || !edgePixels) continue;
    const grabRadius = Math.max(minimumRadiusPixels, Math.hypot(edgePixels.x - centerPixels.x, edgePixels.y - centerPixels.y));
    const distance = Math.hypot(pointer.x - centerPixels.x, pointer.y - centerPixels.y);
    if (distance <= grabRadius && (!nearest || distance < nearest.distance)) nearest = { index, distance };
  }
  return nearest?.index;
}

/**
 * 3D 上の点（waypoint の目印）をつかんで動かす。つかんでいないところのドラッグとクリックには触れない。
 * - つかんだら、OrbitControls と clickHandler に pointerdown を渡さない（capture で先に受けて止める）。
 * - しきい値（dragThresholdPixels）を超えて動かすまではドラッグにしない。動かさずに離せば何も起きない。
 * - 離した時点で onCommit を 1 回呼ぶ。Escape・pointercancel・解除では onCancel。
 */
export function attachHandleDragHandler(
  canvas: HTMLCanvasElement,
  camera: PerspectiveCamera,
  controls: { enabled: boolean },
  overlayGroup: Object3D,
  transformTree: TransformTree,
  selectedFrame: () => string,
  report: (key: string, reason: string) => void,
): () => void {
  let active: ActiveDrag | undefined;
  const groundAt = (event: PointerEvent) => {
    const rectangle = canvas.getBoundingClientRect();
    const position = new Vector2(
      ((event.clientX - rectangle.left) / rectangle.width) * 2 - 1,
      (-(event.clientY - rectangle.top) / rectangle.height) * 2 + 1,
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(position, camera);
    return groundClick(raycaster.ray, selectedFrame(), transformTree, Date.now());
  };
  const draggedPoint = (drag: ActiveDrag, event: PointerEvent) => {
    const ground = groundAt(event);
    if (!ground.isPlaceable) {
      report("handleDrag", ground.reason);
      return undefined;
    }
    report("handleDrag", "");
    return { x: ground.x + drag.offset.x, y: ground.y + drag.offset.y };
  };
  const finish = (drag: ActiveDrag) => {
    active = undefined;
    controls.enabled = drag.wasControlsEnabled;
    if (canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
  };
  const cancel = () => {
    if (!active) return;
    const drag = active;
    finish(drag);
    if (drag.isDragging) drag.owner.onCancel(drag.index);
  };
  const pointerDown = (event: PointerEvent) => {
    // 初期位置の設定モード中は、点の上でもつかまない（押した位置は initialPoseHandler が初期位置に使う）。
    if (active || event.button !== 0 || isInitialPoseMode()) return;
    const owner = getDragHandles();
    const robotToMap = transformTree.lookup(frameNames.robot, frameNames.map);
    if (!owner || !robotToMap || !overlayGroup.visible) return;
    const minimumRadius = event.pointerType === "mouse" ? minimumGrabRadiusPixels.mouse : minimumGrabRadiusPixels.touch;
    const handles = owner.handles();
    const index = pickHandle(handles, overlayGroup, camera, canvas.getBoundingClientRect(), robotToMap.translation.z, { x: event.clientX, y: event.clientY }, minimumRadius);
    const handle = index === undefined ? undefined : handles[index];
    if (index === undefined || !handle) return;
    const ground = groundAt(event);
    if (!ground.isPlaceable) {
      report("handleDrag", ground.reason);
      return;
    }
    // 点をつかんだ。カメラの回転と「クリックで点を置く」に渡さない。
    event.stopImmediatePropagation();
    report("handleDrag", "");
    active = {
      owner, index, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
      offset: { x: handle.x - ground.x, y: handle.y - ground.y },
      isDragging: false, lastPoint: undefined, wasControlsEnabled: controls.enabled,
    };
    controls.enabled = false;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // 捕まえられない pointer（合成された入力など）でも、キャンバスの上なら動かせる。
    }
  };
  const pointerMove = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    if (!active.isDragging && Math.hypot(event.clientX - active.start.x, event.clientY - active.start.y) < dragThresholdPixels) return;
    active.isDragging = true;
    const point = draggedPoint(active, event);
    if (!point) return;
    active.lastPoint = point;
    active.owner.onPreview(active.index, point);
  };
  const pointerUp = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const drag = active;
    finish(drag);
    if (!drag.isDragging) return;
    const point = draggedPoint(drag, event) ?? drag.lastPoint;
    if (point) drag.owner.onCommit(drag.index, point);
    else drag.owner.onCancel(drag.index);
  };
  const pointerCancel = (event: PointerEvent) => {
    if (active && event.pointerId === active.pointerId) cancel();
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") cancel();
  };
  // OrbitControls と clickHandler より先に pointerdown を受けるため capture で登録する。
  canvas.addEventListener("pointerdown", pointerDown, { capture: true });
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", pointerCancel);
  window.addEventListener("keydown", keyDown);
  return () => {
    cancel();
    canvas.removeEventListener("pointerdown", pointerDown, { capture: true });
    canvas.removeEventListener("pointermove", pointerMove);
    canvas.removeEventListener("pointerup", pointerUp);
    canvas.removeEventListener("pointercancel", pointerCancel);
    window.removeEventListener("keydown", keyDown);
  };
}
