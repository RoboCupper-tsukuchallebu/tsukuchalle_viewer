import { Raycaster, Vector2, Vector3, type Camera, type Object3D } from "three";
import { groundClick } from "./groundClick.ts";
import type { TransformTree } from "./transformTree.ts";
import { dragThresholdPixels } from "./pointerThresholds.ts";
import { getDragHandles, isInitialPoseMode, onInitialPoseModeChange, type DragHandle, type DragHandleOwner } from "./viewApi.ts";

/** 点をつかめる最小の半径（ピクセル）。画面上で点が小さくても、指で押せる大きさにする。 */
export const minimumGrabRadiusPixels = { mouse: 12, touch: 24 } as const;

type PixelPoint = { x: number; y: number };
type CanvasRectangle = Pick<DOMRect, "left" | "top" | "width" | "height">;
type ActiveDrag = {
  owner: DragHandleOwner;
  index: number;
  token: object;
  pointerId: number;
  start: PixelPoint;
  /** つかんだ点の中心と、押した地面の点とのずれ（map 座標）。ドラッグ中、このずれを保って点が跳ばないようにする。 */
  offset: { x: number; y: number };
  isDragging: boolean;
  lastPoint: { x: number; y: number } | undefined;
  wasControlsEnabled: boolean;
};

function toPixels(world: Vector3, camera: Camera, rectangle: CanvasRectangle): PixelPoint | undefined {
  const normalized = world.clone().project(camera);
  if (normalized.z < -1 || normalized.z > 1) return undefined;
  return {
    x: rectangle.left + ((normalized.x + 1) / 2) * rectangle.width,
    y: rectangle.top + ((1 - normalized.y) / 2) * rectangle.height,
  };
}

/** 押した位置に最も近い、つかめる点の番号。点の高さは handle.height（描いている高さ）を使う。点の画面上の半径か最小の半径の大きい方の内側にあるものだけを対象にする。 */
export function pickHandle(
  handles: readonly DragHandle[],
  overlayGroup: Object3D,
  camera: Camera,
  rectangle: CanvasRectangle,
  pointer: PixelPoint,
  minimumRadiusPixels: number,
): number | undefined {
  camera.updateMatrixWorld();
  overlayGroup.updateWorldMatrix(true, false);
  const cameraRight = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  let nearest: { index: number; distance: number } | undefined;
  for (const [index, handle] of handles.entries()) {
    const center = overlayGroup.localToWorld(new Vector3(handle.x, handle.y, handle.height));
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
  /** 今描いているカメラ（3D と上から見る表示で替わる）。 */
  activeCamera: () => Camera,
  controls: { enabled: boolean },
  overlayGroup: Object3D,
  transformTree: TransformTree,
  selectedFrame: () => string,
  report: (key: string, reason: string) => void,
): () => void {
  let active: ActiveDrag | undefined;
  /** 今押されている pointer（2 本目以降の指を見分けるため）。 */
  const pressedPointerIds = new Set<number>();
  /**
   * 2 本目の指でドラッグを取り消したあと、すべての指が離れるまでカメラを止め、pointerdown を OrbitControls に渡さない。
   * 渡すと、OrbitControls は 2 本目だけを 1 本指の回転として受け、1 本目と 2 本目の pointermove が交互に基準になって、カメラが毎回大きく振れる。
   * 値は、止める前の controls.enabled。
   */
  let gestureLock: { wasControlsEnabled: boolean } | undefined;
  const unlockGesture = () => {
    if (!gestureLock) return;
    controls.enabled = isInitialPoseMode() ? false : gestureLock.wasControlsEnabled;
    gestureLock = undefined;
  };
  const groundAt = (event: PointerEvent) => {
    const rectangle = canvas.getBoundingClientRect();
    const position = new Vector2(
      ((event.clientX - rectangle.left) / rectangle.width) * 2 - 1,
      (-(event.clientY - rectangle.top) / rectangle.height) * 2 + 1,
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(position, activeCamera());
    return groundClick(raycaster.ray, selectedFrame(), transformTree, Date.now());
  };
  const draggedPoint = (drag: ActiveDrag, event: PointerEvent) => {
    const ground = groundAt(event);
    if (!ground.isPlaceable) {
      report("handleDrag", ground.reason);
      return undefined;
    }
    return { x: ground.x + drag.offset.x, y: ground.y + drag.offset.y };
  };
  const finish = (drag: ActiveDrag) => {
    active = undefined;
    // 初期位置の設定モードに入っていれば、カメラは止めたままにする（モード側が止めている）。
    controls.enabled = isInitialPoseMode() ? false : drag.wasControlsEnabled;
    if (canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
    report("handleDrag", "");
  };
  const cancel = () => {
    if (!active) return;
    const drag = active;
    finish(drag);
    if (drag.isDragging) drag.owner.onCancel(drag.index);
  };
  /** 離した時点で、つかんだ点がまだ同じ点のときだけ確定する（一覧が変わって番号が別の点になっていたら取り消す）。 */
  const commit = (drag: ActiveDrag, point: { x: number; y: number } | undefined) => {
    const isSamePoint = drag.owner.handles()[drag.index]?.token === drag.token;
    if (point && isSamePoint) drag.owner.onCommit(drag.index, point);
    else drag.owner.onCancel(drag.index);
  };
  const pointerDown = (event: PointerEvent) => {
    const hasOtherPointer = [...pressedPointerIds].some((pointerId) => pointerId !== event.pointerId);
    pressedPointerIds.add(event.pointerId);
    if (gestureLock) {
      event.stopImmediatePropagation();
      return;
    }
    if (active) {
      // つかんでいる間にほかの pointer（2 本目の指）が押されたら、ピンチなどとみなして取り消す。
      // すべての指が離れるまでカメラは止めたままにし、この指の pointerdown もカメラに渡さない。
      const drag = active;
      cancel();
      if (event.pointerId !== drag.pointerId) {
        gestureLock = { wasControlsEnabled: drag.wasControlsEnabled };
        controls.enabled = false;
        event.stopImmediatePropagation();
        return;
      }
    }
    // 初期位置の設定モード中は、点の上でもつかまない（押した位置は initialPoseHandler が初期位置に使う）。
    // 2 本目以降の指（isPrimary でない、またはほかの pointer が押されている）もつかまない。
    if (event.button !== 0 || !event.isPrimary || hasOtherPointer || isInitialPoseMode()) return;
    const owner = getDragHandles();
    if (!owner || !overlayGroup.visible) return;
    const minimumRadius = event.pointerType === "mouse" ? minimumGrabRadiusPixels.mouse : minimumGrabRadiusPixels.touch;
    const handles = owner.handles();
    const index = pickHandle(handles, overlayGroup, activeCamera(), canvas.getBoundingClientRect(), { x: event.clientX, y: event.clientY }, minimumRadius);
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
      owner, index, token: handle.token, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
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
    report("handleDrag", "");
    active.lastPoint = point;
    active.owner.onPreview(active.index, point);
  };
  const pointerUp = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const drag = active;
    finish(drag);
    if (drag.isDragging) commit(drag, draggedPoint(drag, event) ?? drag.lastPoint);
  };
  const pointerRelease = (event: PointerEvent) => {
    pressedPointerIds.delete(event.pointerId);
    if (pressedPointerIds.size === 0) unlockGesture();
  };
  const pointerCancel = (event: PointerEvent) => {
    if (active && event.pointerId === active.pointerId) cancel();
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") cancel();
  };
  const releaseMode = onInitialPoseModeChange((isActive) => {
    if (isActive) cancel();
  });
  // OrbitControls と clickHandler より先に pointerdown を受けるため capture で登録する。
  canvas.addEventListener("pointerdown", pointerDown, { capture: true });
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", pointerCancel);
  canvas.addEventListener("lostpointercapture", pointerCancel);
  // 押している pointer の記録は、キャンバスの外で離れても消えるよう window で受ける。
  window.addEventListener("pointerup", pointerRelease, { capture: true });
  window.addEventListener("pointercancel", pointerRelease, { capture: true });
  window.addEventListener("keydown", keyDown);
  return () => {
    cancel();
    unlockGesture();
    releaseMode();
    canvas.removeEventListener("pointerdown", pointerDown, { capture: true });
    canvas.removeEventListener("pointermove", pointerMove);
    canvas.removeEventListener("pointerup", pointerUp);
    canvas.removeEventListener("pointercancel", pointerCancel);
    canvas.removeEventListener("lostpointercapture", pointerCancel);
    window.removeEventListener("pointerup", pointerRelease, { capture: true });
    window.removeEventListener("pointercancel", pointerRelease, { capture: true });
    window.removeEventListener("keydown", keyDown);
  };
}
