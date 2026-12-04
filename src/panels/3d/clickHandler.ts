import { Raycaster, Vector2, type Camera } from "three";
import { groundClick } from "./groundClick.ts";
import type { TransformTree } from "./transformTree.ts";
import { dragThresholdPixels } from "./pointerThresholds.ts";
import { isInitialPoseMode, notifyGroundClick } from "./viewApi.ts";

export function attachClickHandler(
  canvas: HTMLCanvasElement,
  /** 今描いているカメラ（3D と上から見る表示で替わる）。 */
  activeCamera: () => Camera,
  transformTree: TransformTree,
  selectedFrame: () => string,
  report: (key: string, reason: string) => void,
): () => void {
  const ignoredPointerIds = new Set<number>();
  let pointer: { x: number; y: number; pointerId: number } | undefined;
  const pointerDown = (event: PointerEvent) => {
    // 2 本目以降の指は点の配置にしない。ピンチなどの途中なので、1 本目のクリックも取り消す。
    if (!event.isPrimary || (pointer && pointer.pointerId !== event.pointerId)) {
      pointer = undefined;
      ignoredPointerIds.add(event.pointerId);
      return;
    }
    pointer = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  };
  const pointerCancel = (event: PointerEvent) => {
    ignoredPointerIds.delete(event.pointerId);
    pointer = undefined;
  };
  const pointerUp = (event: PointerEvent) => {
    if (ignoredPointerIds.delete(event.pointerId)) return;
    // 初期位置の設定モードでは、クリックを waypoint にしない（initialPoseHandler が使う）。
    if (isInitialPoseMode()) {
      pointer = undefined;
      return;
    }
    if (!pointer || Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) >= dragThresholdPixels) {
      pointer = undefined;
      return;
    }
    pointer = undefined;
    const canvasRectangle = canvas.getBoundingClientRect();
    const position = new Vector2(
      ((event.clientX - canvasRectangle.left) / canvasRectangle.width) * 2 - 1,
      (-(event.clientY - canvasRectangle.top) / canvasRectangle.height) * 2 + 1,
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(position, activeCamera());
    const result = groundClick(raycaster.ray, selectedFrame(), transformTree, Date.now());
    report("click", result.isPlaceable ? "" : result.reason);
    notifyGroundClick(result);
  };
  canvas.addEventListener("pointerdown", pointerDown);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", pointerCancel);
  return () => {
    canvas.removeEventListener("pointerdown", pointerDown);
    canvas.removeEventListener("pointerup", pointerUp);
    canvas.removeEventListener("pointercancel", pointerCancel);
  };
}
