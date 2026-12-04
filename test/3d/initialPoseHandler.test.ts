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

function pointer(type: string, clientX: number, clientY: number, pointerId = 1, pointerType = "mouse"): void {
  canvas.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientX, clientY, button: 0, pointerId, isPrimary: pointerId === 1, pointerType }));
}

function touch(type: string, clientX: number, clientY: number, pointerId = 1): void {
  pointer(type, clientX, clientY, pointerId, "touch");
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

  test("右ボタンの押下とドラッグは候補にしない（視点の操作に使う）。左ボタンに戻れば候補にする", () => {
    setInitialPoseMode(true);
    const rightButton = (type: string, clientX: number, clientY: number) => {
      canvas.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { clientX, clientY, button: 2, pointerId: 1, isPrimary: true, pointerType: "mouse" }));
    };

    rightButton("pointerdown", 50, 50);
    rightButton("pointermove", 90, 50);
    rightButton("pointerup", 90, 50);

    expect(picks).toEqual([]);
    pointer("pointerdown", 50, 50);
    expect(picks).toHaveLength(1);
  });

  test("モード中の右クリックでは、コンテキストメニューを出さない。モードの外では何もしない", () => {
    const contextMenu = () => {
      const event = new Event("contextmenu", { bubbles: true, cancelable: true });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(contextMenu()).toBe(false);
    setInitialPoseMode(true);
    expect(contextMenu()).toBe(true);
    setInitialPoseMode(false);
    expect(contextMenu()).toBe(false);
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

  test("ピンチの後、候補は押す前のまま（1 本目の指の位置を候補にせず、向きのドラッグもしない）", () => {
    setInitialPoseMode(true);
    touch("pointerdown", 50, 50);

    touch("pointerdown", 80, 80, 2);
    touch("pointermove", 90, 50);
    touch("pointermove", 95, 95, 2);
    touch("pointerup", 95, 95, 2);
    touch("pointerup", 90, 50);

    expect(picks).toEqual([]);
  });

  test("指で押して動かさずに離したら、離した時点で押した位置を候補にする（yaw は未指定）", () => {
    setInitialPoseMode(true);

    touch("pointerdown", 50, 50);
    const picksWhilePressed = picks.length;
    touch("pointerup", 50, 50);

    expect(picksWhilePressed).toBe(0);
    expect(picks).toHaveLength(1);
    expect(picks[0]?.x).toBeCloseTo(0, 6);
    expect(picks[0]?.y).toBeCloseTo(0, 6);
    expect(picks[0]?.yawRadians).toBeUndefined();
  });

  test("指でしきい値より大きく動かすと、押した位置と向きを候補にし、離したときに位置だけの候補は出さない", () => {
    setInitialPoseMode(true);
    touch("pointerdown", 50, 50);

    touch("pointermove", 90, 50);
    touch("pointerup", 90, 50);

    expect(picks).toHaveLength(1);
    expect(picks[0]?.x).toBeCloseTo(0, 6);
    expect(picks[0]?.y).toBeCloseTo(0, 6);
    expect(picks[0]?.yawRadians).toBeCloseTo(0, 6);
  });

  test("指の操作がブラウザに取り消された（pointercancel）ときは、候補にしない", () => {
    setInitialPoseMode(true);
    touch("pointerdown", 50, 50);

    touch("pointercancel", 50, 50);

    expect(picks).toEqual([]);
  });

  test("マウスでも 2 本目の pointer が来たら向きのドラッグをやめる", () => {
    setInitialPoseMode(true);
    pointer("pointerdown", 50, 50);

    pointer("pointerdown", 80, 80, 2);
    pointer("pointermove", 90, 50);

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
