// @vitest-environment happy-dom
import { PerspectiveCamera } from "three";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { attachInitialPoseHandler } from "../../src/panels/3d/initialPoseHandler.ts";
import {
  onGroundClick, onGroundClickRejected, onInitialPosePick, registerMapHeightProvider, setInitialPoseMode, type InitialPosePick,
} from "../../src/panels/3d/viewApi.ts";
import { attachClickHandler } from "../../src/panels/3d/clickHandler.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";

const canvasSize = 100;
let canvas: HTMLCanvasElement;
let camera: PerspectiveCamera;
let controls: { enabled: boolean };
let picks: InitialPosePick[];
let releases: (() => void)[];
const report = vi.fn();

function pointer(type: string, clientX: number, clientY: number, pointerId = 1): void {
  canvas.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientX, clientY, button: 0, pointerId, isPrimary: pointerId === 1 }));
}

beforeEach(() => {
  canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: canvasSize, height: canvasSize, right: canvasSize, bottom: canvasSize, x: 0, y: 0, toJSON: () => ({}) });
  canvas.setPointerCapture = () => undefined;
  canvas.releasePointerCapture = () => undefined;
  canvas.hasPointerCapture = () => true;
  // 真上から地面（z = 0）を見下ろす。画面の右が +x、上が +y。
  camera = new PerspectiveCamera(50, 1, 0.05, 1000);
  camera.up.set(0, 1, 0);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  controls = { enabled: true };
  picks = [];
  report.mockClear();
  releases = [
    onInitialPosePick((pick) => { picks.push(pick); }),
    attachInitialPoseHandler(canvas, () => camera, controls, () => "map", () => undefined, report),
  ];
});

afterEach(() => {
  setInitialPoseMode(false);
  releases.forEach((release) => { release(); });
});

describe("初期位置のクリックとドラッグ", () => {
  test("モードが無効のときは何もせず、カメラも止めない", () => {
    pointer("pointerdown", 50, 50);

    expect(picks).toEqual([]);
    expect(controls.enabled).toBe(true);
  });

  test("モード中はカメラを止め、押した位置を map 座標の候補にする（yaw はまだ未指定）", () => {
    setInitialPoseMode(true);

    pointer("pointerdown", 50, 50);

    expect(controls.enabled).toBe(false);
    expect(picks).toHaveLength(1);
    expect(picks[0]?.x).toBeCloseTo(0, 6);
    expect(picks[0]?.y).toBeCloseTo(0, 6);
    expect(picks[0]?.yawRadians).toBeUndefined();
    setInitialPoseMode(false);
    expect(controls.enabled).toBe(true);
  });

  test("しきい値より大きく動かすと、押した点から動かした点への向きを yaw にする", () => {
    setInitialPoseMode(true);
    pointer("pointerdown", 50, 50);

    pointer("pointermove", 52, 50);
    pointer("pointermove", 90, 50);
    pointer("pointerup", 90, 50);
    pointer("pointermove", 50, 10);

    const yaws = picks.map((pick) => pick.yawRadians);
    expect(yaws).toHaveLength(2);
    expect(yaws[1]).toBeCloseTo(0, 6);
  });

  test("2 本目の指（ピンチ）が来たら、向きのドラッグをやめ、2 本目は候補にしない（上から見る表示で拡大できる）", () => {
    setInitialPoseMode(true);
    pointer("pointerdown", 50, 50);

    pointer("pointerdown", 80, 80, 2);
    pointer("pointermove", 90, 50);
    pointer("pointermove", 95, 95, 2);

    expect(picks).toHaveLength(1);
    expect(picks[0]?.yawRadians).toBeUndefined();
  });

  test("地図の高さはドラッグを始めたときに 1 回だけ求め、動かすたびには求めない", () => {
    const heightAt = vi.fn(() => 4);
    releases.push(registerMapHeightProvider(heightAt));
    setInitialPoseMode(true);
    pointer("pointerdown", 50, 50);
    const callsAfterPress = heightAt.mock.calls.length;

    pointer("pointermove", 60, 50);
    pointer("pointermove", 80, 50);

    expect(heightAt.mock.calls.length).toBe(callsAfterPress);
    expect(picks.at(-1)?.groundHeight).toBe(4);
    expect(picks.at(-1)?.yawRadians).toBeCloseTo(0, 6);
  });

  test("上へドラッグすると +y の向き（画面の上が +y）", () => {
    setInitialPoseMode(true);
    pointer("pointerdown", 50, 50);

    pointer("pointermove", 50, 10);

    expect(picks.at(-1)?.yawRadians).toBeCloseTo(Math.PI / 2, 6);
  });

  test("地図の高さがあれば候補に載せ、その高さの平面で位置を決める", () => {
    const releaseHeight = registerMapHeightProvider(() => 4);
    releases.push(releaseHeight);
    setInitialPoseMode(true);

    pointer("pointerdown", 50, 50);

    expect(picks[0]?.groundHeight).toBe(4);
  });

  test("表示フレームが map でなければ、候補にせず理由を出す", () => {
    releases.forEach((release) => { release(); });
    releases = [onInitialPosePick((pick) => { picks.push(pick); }), attachInitialPoseHandler(canvas, () => camera, controls, () => "odom", () => undefined, report)];
    setInitialPoseMode(true);

    pointer("pointerdown", 50, 50);

    expect(picks).toEqual([]);
    expect(report).toHaveBeenCalledWith("initialPose", "表示フレームが map ではありません");
  });

  test("モードが無効のときは、同じクリックが地面クリックとして通知される（対照）", () => {
    const rejectedClicks = vi.fn();
    releases.push(onGroundClickRejected(rejectedClicks), attachClickHandler(canvas, () => camera, new TransformTree(), () => "map", report));

    pointer("pointerdown", 50, 50);
    pointer("pointerup", 50, 50);

    expect(rejectedClicks).toHaveBeenCalledTimes(1);
  });

  test("モード中のクリックは waypoint の地面クリックに流れない", () => {
    const groundClicks = vi.fn();
    const rejectedClicks = vi.fn();
    releases.push(onGroundClick(groundClicks), onGroundClickRejected(rejectedClicks), attachClickHandler(canvas, () => camera, new TransformTree(), () => "map", report));
    setInitialPoseMode(true);

    pointer("pointerdown", 50, 50);
    pointer("pointerup", 50, 50);

    expect(groundClicks).not.toHaveBeenCalled();
    expect(rejectedClicks).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalledWith("click", expect.anything());
  });
});
