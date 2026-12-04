// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Group, PerspectiveCamera, Vector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { attachHandleDragHandler } from "../../src/panels/3d/handleDrag.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";
import { registerDragHandles, type DragHandleOwner } from "../../src/panels/3d/viewApi.ts";

// 本物の OrbitControls（three）をつないで、点の上から始めたピンチでカメラが跳ねないことを確かめる。
const canvasRectangle = { left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) };
const identity = { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
/** ピンチの 1 回の動き（ピクセル）。この程度の動きで方位角が大きく変わるなら、カメラが跳ねている。 */
const pinchStepPixels = 4;
const pinchStepCount = 10;
/** ピンチの間、カメラは止まったままのはず。浮動小数点の誤差だけ許す。 */
const maximumPinchAzimuthChangeRadians = 1e-6;
/** 通常の 1 本指の回転（50 ピクセル）の方位角の変化は、これより十分大きい。 */
const minimumRotationAzimuthChangeRadians = 0.1;

function clientOf(camera: PerspectiveCamera, x: number, y: number): { x: number; y: number } {
  const normalized = new Vector3(x, y, 0).project(camera);
  return { x: ((normalized.x + 1) / 2) * canvasRectangle.width, y: ((1 - normalized.y) / 2) * canvasRectangle.height };
}

let cleanup: (() => void)[] = [];
beforeEach(() => { cleanup = []; });
afterEach(() => { cleanup.forEach((action) => { action(); }); });

function setUp() {
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => canvasRectangle;
  // OrbitControls は回転量を clientHeight で割る（happy-dom では 0 になるので与える）。
  Object.defineProperties(canvas, { clientWidth: { value: canvasRectangle.width }, clientHeight: { value: canvasRectangle.height } });
  canvas.setPointerCapture = vi.fn();
  canvas.releasePointerCapture = vi.fn();
  canvas.hasPointerCapture = () => true;
  document.body.append(canvas);
  const camera = new PerspectiveCamera(50, 1, 0.05, 1000);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -10, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const controls = new OrbitControls(camera, canvas);
  controls.update();
  const owner: DragHandleOwner = {
    handles: () => [{ x: 0, y: 0, radiusMeters: 0.2, height: 0, token }],
    onPreview: vi.fn(),
    onCommit: vi.fn(),
    onCancel: vi.fn(),
  };
  const token = {};
  const tree = new TransformTree();
  tree.update({ transforms: [{ header: { frame_id: "map" }, child_frame_id: "base_link", transform: identity }] }, true, 0);
  cleanup.push(registerDragHandles(owner), attachHandleDragHandler(canvas, () => camera, controls, new Group(), tree, () => "map", vi.fn()), () => { controls.dispose(); canvas.remove(); });
  const fire = (type: string, point: { x: number; y: number }, pointerId: number, isPrimary: boolean) => {
    const event = new PointerEvent(type, { clientX: point.x, clientY: point.y, pointerId, isPrimary, pointerType: "touch", button: 0, bubbles: true, cancelable: true });
    // OrbitControls は pageX・pageY を読む（happy-dom の PointerEvent には無いので、画面の位置と同じ値を与える）。
    Object.defineProperties(event, { pageX: { value: point.x }, pageY: { value: point.y } });
    canvas.dispatchEvent(event);
  };
  const azimuth = () => { controls.update(); return controls.getAzimuthalAngle(); };
  return { camera, controls, owner, fire, azimuth };
}

describe("本物の OrbitControls をつないだ 2 本指の操作", () => {
  it("点の上から始めたピンチで、2 本目のあと、カメラの方位角が跳ねない", () => {
    // Arrange: 1 本目の指で点をつかみ、しきい値を超えて動かす。
    const { camera, controls, owner, fire, azimuth } = setUp();
    const onPoint = clientOf(camera, 0, 0);
    const secondFinger = { x: onPoint.x + 120, y: onPoint.y + 60 };
    fire("pointerdown", onPoint, 1, true);
    fire("pointermove", { x: onPoint.x + 20, y: onPoint.y + 10 }, 1, true);

    // Act: 2 本目の指が触れ、2 本の指を交互に少しずつ動かす。
    fire("pointerdown", secondFinger, 2, false);
    const before = azimuth();
    let firstFinger = { x: onPoint.x + 20, y: onPoint.y + 10 };
    let second = secondFinger;
    for (let step = 0; step < pinchStepCount; step += 1) {
      firstFinger = { x: firstFinger.x - pinchStepPixels, y: firstFinger.y };
      second = { x: second.x + pinchStepPixels, y: second.y };
      fire("pointermove", firstFinger, 1, true);
      fire("pointermove", second, 2, false);
    }
    const after = azimuth();

    // Assert: 取り消しで位置は元のまま。カメラは跳ねず、全部の指を離すまで止まったまま。
    expect(owner.onCancel).toHaveBeenCalledWith(0);
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(Math.abs(after - before)).toBeLessThan(maximumPinchAzimuthChangeRadians);
    expect(controls.enabled).toBe(false);
  });

  it("全部の指を離したあとは、1 本指で通常どおりカメラを回せ、点もまたつかめる", () => {
    // Arrange: 点の上から始めたピンチを、全部の指を離して終える。
    const { camera, controls, owner, fire, azimuth } = setUp();
    const onPoint = clientOf(camera, 0, 0);
    fire("pointerdown", onPoint, 1, true);
    fire("pointermove", { x: onPoint.x + 20, y: onPoint.y }, 1, true);
    fire("pointerdown", { x: 300, y: 300 }, 2, false);
    fire("pointerup", { x: 300, y: 300 }, 2, false);
    expect(controls.enabled, "1 本目の指がまだ残っている間は止めたまま").toBe(false);
    fire("pointerup", { x: onPoint.x + 20, y: onPoint.y }, 1, true);
    expect(controls.enabled).toBe(true);

    // Act: 点のないところで 1 本指のドラッグ。
    const start = { x: 60, y: 340 };
    const before = azimuth();
    fire("pointerdown", start, 3, true);
    fire("pointermove", { x: start.x + 25, y: start.y }, 3, true);
    fire("pointermove", { x: start.x + 50, y: start.y }, 3, true);
    fire("pointerup", { x: start.x + 50, y: start.y }, 3, true);

    // Assert: カメラが回り、点はつかまれていない。
    expect(Math.abs(azimuth() - before)).toBeGreaterThan(minimumRotationAzimuthChangeRadians);
    expect(owner.onCommit).not.toHaveBeenCalled();

    // 点の上からはまたつかめる。
    fire("pointerdown", onPoint, 4, true);
    expect(controls.enabled).toBe(false);
    fire("pointerup", onPoint, 4, true);
    expect(controls.enabled).toBe(true);
  });
});
