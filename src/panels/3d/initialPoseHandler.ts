import { Raycaster, Vector2, type Camera } from "three";
import { frameNames } from "../../config.ts";
import { pickOnTerrain } from "./horizontalPlane.ts";
import { dragThresholdPixels } from "./pointerThresholds.ts";
import { getLastKnownRobotHeight, getMapHeightAt, isInitialPoseMode, notifyInitialPosePick, onInitialPoseModeChange } from "./viewApi.ts";

/** 地図の点も TF も無いときに光線を当てる平面の高さ。 */
const fallbackPlaneHeight = 0;

/** groundHeight は押した時点で 1 回だけ求める（地図は最大 200 万点で、ドラッグ中に毎回は走査しない）。 */
type Drag = { pointerId: number; x: number; y: number; planeHeight: number; groundHeight: number | undefined; startClientX: number; startClientY: number };

/**
 * 初期位置の設定モード中だけ、押した位置を初期位置にし、ドラッグで向き（押した点から離した点への向き）を決める。
 * 表示フレームは map に固定される（frameSelection）ので、map への TF が無い INITIALIZING 中でも光線をそのまま map として使える。
 * モード中は OrbitControls を止める。
 */
export function attachInitialPoseHandler(
  canvas: HTMLCanvasElement,
  /** 今描いているカメラ（3D と上から見る表示で替わる）。 */
  activeCamera: () => Camera,
  controls: { enabled: boolean },
  selectedFrame: () => string,
  typicalHeight: () => number | undefined,
  report: (key: string, reason: string) => void,
): () => void {
  let drag: Drag | undefined;
  const rayAt = (event: PointerEvent) => {
    const rectangle = canvas.getBoundingClientRect();
    const position = new Vector2(
      ((event.clientX - rectangle.left) / rectangle.width) * 2 - 1,
      (-(event.clientY - rectangle.top) / rectangle.height) * 2 + 1,
    );
    const raycaster = new Raycaster();
    raycaster.setFromCamera(position, activeCamera());
    return raycaster.ray;
  };
  const pointerDown = (event: PointerEvent) => {
    if (!isInitialPoseMode()) return;
    // 2 本目の指はピンチ（上から見る表示の拡大・移動）。候補にせず、向きのドラッグもやめる（押した位置は残す）。
    if (!event.isPrimary) {
      drag = undefined;
      return;
    }
    if (event.button !== 0) return;
    if (selectedFrame() !== frameNames.map) {
      report("initialPose", "表示フレームが map ではありません");
      return;
    }
    const startHeight = getLastKnownRobotHeight()?.z ?? typicalHeight() ?? fallbackPlaneHeight;
    const picked = pickOnTerrain(rayAt(event), startHeight, getMapHeightAt);
    if (!picked) {
      report("initialPose", "地面と交差しません（視線の向きを変えてください）");
      return;
    }
    report("initialPose", "");
    const groundHeight = getMapHeightAt(picked.x, picked.y);
    drag = { pointerId: event.pointerId, x: picked.x, y: picked.y, planeHeight: picked.planeHeight, groundHeight, startClientX: event.clientX, startClientY: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    notifyInitialPosePick({ x: picked.x, y: picked.y, yawRadians: undefined, groundHeight });
  };
  const pointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId || Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) < dragThresholdPixels) return;
    const target = pickOnTerrain(rayAt(event), drag.planeHeight, () => undefined);
    if (!target) return;
    notifyInitialPosePick({ x: drag.x, y: drag.y, yawRadians: Math.atan2(target.y - drag.y, target.x - drag.x), groundHeight: drag.groundHeight });
  };
  const pointerEnd = (event: PointerEvent) => {
    if (drag && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    drag = undefined;
  };
  const applyMode = (isActive: boolean) => {
    controls.enabled = !isActive;
    if (!isActive) drag = undefined;
  };
  applyMode(isInitialPoseMode());
  const releaseMode = onInitialPoseModeChange(applyMode);
  canvas.addEventListener("pointerdown", pointerDown);
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerEnd);
  canvas.addEventListener("pointercancel", pointerEnd);
  return () => {
    releaseMode();
    controls.enabled = true;
    canvas.removeEventListener("pointerdown", pointerDown);
    canvas.removeEventListener("pointermove", pointerMove);
    canvas.removeEventListener("pointerup", pointerEnd);
    canvas.removeEventListener("pointercancel", pointerEnd);
  };
}
