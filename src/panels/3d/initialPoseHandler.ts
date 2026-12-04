import { Raycaster, Vector2, type Camera } from "three";
import { frameNames } from "../../config.ts";
import { pickOnTerrain } from "./horizontalPlane.ts";
import { dragThresholdPixels } from "./pointerThresholds.ts";
import { getLastKnownRobotHeight, getMapHeightAt, isInitialPoseMode, notifyInitialPosePick, onInitialPoseModeChange } from "./viewApi.ts";

/** 地図の点も TF も無いときに光線を当てる平面の高さ。 */
const fallbackPlaneHeight = 0;

/**
 * groundHeight は押した時点で 1 回だけ求める（地図は最大 200 万点で、ドラッグ中に毎回は走査しない）。
 * isPositionPending: 指（touch）で押した位置をまだ候補に出していない。2 本目の指（ピンチ）が来たら候補を変えずに捨てるため、
 * 離したとき・向きのドラッグを始めたときに初めて候補にする。マウス・ペンでは押した時点で候補にする。
 */
type Drag = {
  pointerId: number;
  x: number;
  y: number;
  planeHeight: number;
  groundHeight: number | undefined;
  startClientX: number;
  startClientY: number;
  isPositionPending: boolean;
};

/**
 * 初期位置の設定モード中だけ、押した位置を初期位置にし、ドラッグで向き（押した点から離した点への向き）を決める。
 * 表示フレームは map に固定される（frameSelection）ので、map への TF が無い INITIALIZING 中でも光線をそのまま map として使える。
 * モード中は左ドラッグと 1 本指をカメラから外す（controls.enabled）。ホイール・右ドラッグ・2 本指では視点を動かせる（topDownView）。
 * 右クリックのコンテキストメニューは出さない（右ドラッグを視点の操作に使うため）。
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
    // 2 本目の指はピンチ（上から見る表示の拡大・移動）。候補にせず、向きのドラッグもやめる。
    // 1 本目の指の位置はまだ候補に出していないので、候補は押す前のまま残る。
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
    const isPositionPending = event.pointerType === "touch";
    drag = {
      pointerId: event.pointerId, x: picked.x, y: picked.y, planeHeight: picked.planeHeight, groundHeight,
      startClientX: event.clientX, startClientY: event.clientY, isPositionPending,
    };
    canvas.setPointerCapture(event.pointerId);
    if (!isPositionPending) notifyInitialPosePick({ x: picked.x, y: picked.y, yawRadians: undefined, groundHeight });
  };
  const pointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId || Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) < dragThresholdPixels) return;
    const target = pickOnTerrain(rayAt(event), drag.planeHeight, () => undefined);
    if (!target) return;
    // 向きの候補は位置も載せて出すので、指で押した位置もここで候補になる。
    drag = { ...drag, isPositionPending: false };
    notifyInitialPosePick({ x: drag.x, y: drag.y, yawRadians: Math.atan2(target.y - drag.y, target.x - drag.x), groundHeight: drag.groundHeight });
  };
  const releaseDrag = (event: PointerEvent) => {
    if (drag && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    drag = undefined;
  };
  /** 指で押して動かさずに離した（タップ）ときだけ、ここで位置を候補にする。 */
  const pointerUp = (event: PointerEvent) => {
    const finishedDrag = drag;
    releaseDrag(event);
    if (finishedDrag?.isPositionPending !== true || event.pointerId !== finishedDrag.pointerId) return;
    notifyInitialPosePick({ x: finishedDrag.x, y: finishedDrag.y, yawRadians: undefined, groundHeight: finishedDrag.groundHeight });
  };
  const preventContextMenu = (event: Event) => {
    if (isInitialPoseMode()) event.preventDefault();
  };
  const applyMode = (isActive: boolean) => {
    controls.enabled = !isActive;
    if (!isActive) drag = undefined;
  };
  applyMode(isInitialPoseMode());
  const releaseMode = onInitialPoseModeChange(applyMode);
  canvas.addEventListener("pointerdown", pointerDown);
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", releaseDrag);
  canvas.addEventListener("contextmenu", preventContextMenu);
  return () => {
    releaseMode();
    controls.enabled = true;
    canvas.removeEventListener("pointerdown", pointerDown);
    canvas.removeEventListener("pointermove", pointerMove);
    canvas.removeEventListener("pointerup", pointerUp);
    canvas.removeEventListener("pointercancel", releaseDrag);
    canvas.removeEventListener("contextmenu", preventContextMenu);
  };
}
