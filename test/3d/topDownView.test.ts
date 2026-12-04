// @vitest-environment happy-dom
import { BufferGeometry, Group, MOUSE, PerspectiveCamera, Points, PointsMaterial, TOUCH, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createViewCameras, orthographicBounds, pixelsPerMeter, withPointSizesInPixels, type ViewCameras } from "../../src/panels/3d/topDownView.ts";

let canvas: HTMLCanvasElement;
let perspective: PerspectiveCamera;
let cameras: ViewCameras;

beforeEach(() => {
  canvas = document.createElement("canvas");
  document.body.append(canvas);
  perspective = new PerspectiveCamera(50, 1, 0.05, 10000);
  perspective.up.set(0, 0, 1);
  perspective.position.set(12, -12, 12);
  cameras = createViewCameras(perspective, canvas);
  cameras.perspectiveControls.target.set(3, 4, 1);
  cameras.perspectiveControls.update();
});

afterEach(() => {
  cameras.dispose();
  canvas.remove();
});

describe("正射影の範囲と点の大きさ", () => {
  test("縦の半分の幅と縦横比から、左右上下を決める", () => {
    expect(orthographicBounds(10, 2)).toEqual({ left: -20, right: 20, top: 10, bottom: -10 });
  });

  test("1 m が何ピクセルか（zoom を含む）", () => {
    expect(pixelsPerMeter(400, 2, 10)).toBe(40);
  });

  test("描く間だけ点の大きさをピクセルにし、描いたあと m に戻す（最小の大きさは守る）", () => {
    const group = new Group();
    const material = new PointsMaterial({ size: 0.08 });
    const tiny = new PointsMaterial({ size: 0.01 });
    group.add(new Points(new BufferGeometry(), material), new Points(new BufferGeometry(), tiny));
    const sizesWhileDrawing: number[] = [];

    withPointSizesInPixels(group, 50, () => { sizesWhileDrawing.push(material.size, tiny.size); });

    expect(sizesWhileDrawing[0]).toBeCloseTo(4, 6);
    expect(sizesWhileDrawing[1]).toBeGreaterThanOrEqual(1);
    expect(material.size).toBe(0.08);
    expect(tiny.size).toBe(0.01);
  });
});

describe("上から見る表示の切り替え", () => {
  test("既定は今までの 3D（透視）のカメラ", () => {
    expect(cameras.isTopDown).toBe(false);
    expect(cameras.activeCamera()).toBe(perspective);
  });

  test("切り替えると、今見ている場所の真上から見下ろし、画面の上が +y、右が +x になる", () => {
    cameras.setTopDown(true);
    const camera = cameras.activeCamera();
    camera.updateMatrixWorld();

    expect(camera).not.toBe(perspective);
    expect(camera.position.x).toBeCloseTo(3, 2);
    expect(camera.position.y).toBeCloseTo(4, 2);
    const forward = camera.getWorldDirection(new Vector3());
    expect(forward.z).toBeCloseTo(-1, 5);
    const screenUp = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const screenRight = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    expect(screenUp.y).toBeCloseTo(1, 5);
    expect(screenRight.x).toBeCloseTo(1, 5);
  });

  test("上から見る間は透視のカメラの操作を止め、回転はさせない", () => {
    cameras.setTopDown(true);

    expect(cameras.perspectiveControls.enabled).toBe(false);
    expect(cameras.orthographicControls.enabled).toBe(true);
    expect(cameras.orthographicControls.enableRotate).toBe(false);
    expect(cameras.orthographicControls.mouseButtons.LEFT).toBe(MOUSE.PAN);
  });

  test("カメラを止める（初期位置・点のドラッグ）と、上から見る間は左ドラッグと 1 本指を外し、ホイールと右ドラッグは残す", () => {
    cameras.setTopDown(true);
    cameras.pointerControls.enabled = false;

    expect(cameras.pointerControls.enabled).toBe(false);
    expect(cameras.orthographicControls.enabled).toBe(true);
    expect(cameras.orthographicControls.mouseButtons.LEFT).toBeNull();
    expect(cameras.orthographicControls.touches.ONE).toBeNull();
    expect(cameras.orthographicControls.mouseButtons.RIGHT).toBe(MOUSE.PAN);

    cameras.pointerControls.enabled = true;
    expect(cameras.orthographicControls.mouseButtons.LEFT).toBe(MOUSE.PAN);
    expect(cameras.orthographicControls.touches.ONE).toBe(TOUCH.PAN);
  });

  test("透視のときにカメラを止める（初期位置・点のドラッグ）と、左ドラッグと 1 本指だけ外し、右ドラッグを回転にして、ホイール・2 本指は残す", () => {
    const perspectiveControls = cameras.perspectiveControls;

    cameras.pointerControls.enabled = false;

    expect(perspectiveControls.enabled).toBe(true);
    expect(perspectiveControls.mouseButtons.LEFT).toBeNull();
    expect(perspectiveControls.mouseButtons.RIGHT).toBe(MOUSE.ROTATE);
    expect(perspectiveControls.mouseButtons.MIDDLE).toBe(MOUSE.DOLLY);
    expect(perspectiveControls.touches.ONE).toBeNull();
    expect(perspectiveControls.touches.TWO).toBe(TOUCH.DOLLY_PAN);
    expect(perspectiveControls.enableZoom).toBe(true);
    expect(perspectiveControls.enableRotate).toBe(true);
    expect(perspectiveControls.enablePan).toBe(true);

    cameras.pointerControls.enabled = true;

    expect(perspectiveControls.enabled).toBe(true);
    expect(perspectiveControls.mouseButtons.LEFT).toBe(MOUSE.ROTATE);
    expect(perspectiveControls.mouseButtons.RIGHT).toBe(MOUSE.PAN);
    expect(perspectiveControls.touches.ONE).toBe(TOUCH.ROTATE);
    expect(perspectiveControls.touches.TWO).toBe(TOUCH.DOLLY_PAN);
  });

  test("カメラを止めたまま上から見る表示に出入りしても、3D の左ドラッグと 1 本指は外れたまま、上から見る間は 3D の操作が止まる", () => {
    cameras.pointerControls.enabled = false;

    cameras.setTopDown(true);
    expect(cameras.perspectiveControls.enabled).toBe(false);
    expect(cameras.orthographicControls.enabled).toBe(true);
    expect(cameras.orthographicControls.mouseButtons.LEFT).toBeNull();
    expect(cameras.orthographicControls.mouseButtons.RIGHT).toBe(MOUSE.PAN);

    cameras.setTopDown(false);
    expect(cameras.perspectiveControls.enabled).toBe(true);
    expect(cameras.orthographicControls.enabled).toBe(false);
    expect(cameras.perspectiveControls.mouseButtons.LEFT).toBeNull();
    expect(cameras.perspectiveControls.mouseButtons.RIGHT).toBe(MOUSE.ROTATE);
    expect(cameras.perspectiveControls.touches.ONE).toBeNull();
  });

  test("戻すと透視のカメラになり、上から見る間に動かした分だけ 3D の視点も動く", () => {
    const before = perspective.position.clone();
    cameras.setTopDown(true);
    cameras.orthographicControls.target.set(13, 9, 1);

    cameras.setTopDown(false);

    expect(cameras.activeCamera()).toBe(perspective);
    expect(cameras.perspectiveControls.enabled).toBe(true);
    expect(cameras.perspectiveControls.target.x).toBeCloseTo(13, 6);
    expect(cameras.perspectiveControls.target.y).toBeCloseTo(9, 6);
    expect(perspective.position.x - before.x).toBeCloseTo(10, 6);
    expect(perspective.position.y - before.y).toBeCloseTo(5, 6);
  });
});
