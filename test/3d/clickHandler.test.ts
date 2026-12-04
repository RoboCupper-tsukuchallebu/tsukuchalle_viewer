// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PerspectiveCamera } from "three";
import { attachClickHandler } from "../../src/panels/3d/clickHandler.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";
import { onGroundClick } from "../../src/panels/3d/viewApi.ts";

const identity = { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
const rectangle = { left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) };

function setUp() {
  const tree = new TransformTree();
  tree.update({ transforms: [{ header: { frame_id: "map" }, child_frame_id: "base_link", transform: identity }] }, true, 0);
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => rectangle;
  const camera = new PerspectiveCamera(50, 1, 0.05, 1000);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -10, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const placed = vi.fn();
  const releasePlaced = onGroundClick(placed);
  const detach = attachClickHandler(canvas, () => camera, tree, () => "map", vi.fn());
  const fire = (type: string, x: number, y: number, init: PointerEventInit) => {
    canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerType: "touch", bubbles: true, ...init }));
  };
  return { placed, fire, dispose: () => { detach(); releasePlaced(); } };
}

let dispose: (() => void) | undefined;
beforeEach(() => { dispose = undefined; });
afterEach(() => { dispose?.(); });

describe("クリックで点を置く", () => {
  it("1 本の指の短いタップは点を置く", () => {
    const { placed, fire, dispose: release } = setUp();
    dispose = release;
    fire("pointerdown", 200, 200, { pointerId: 1, isPrimary: true });
    fire("pointerup", 200, 200, { pointerId: 1, isPrimary: true });
    expect(placed).toHaveBeenCalledTimes(1);
  });

  it("2 本目の指のタップでは点を置かず、1 本目のタップも取り消す（ピンチの途中）", () => {
    const { placed, fire, dispose: release } = setUp();
    dispose = release;
    fire("pointerdown", 200, 200, { pointerId: 1, isPrimary: true });
    fire("pointerdown", 220, 210, { pointerId: 2, isPrimary: false });
    fire("pointerup", 220, 210, { pointerId: 2, isPrimary: false });
    fire("pointerup", 200, 200, { pointerId: 1, isPrimary: true });
    expect(placed).not.toHaveBeenCalled();
  });

  it("2 本の指が終わったあとの次のタップは、また点を置く", () => {
    const { placed, fire, dispose: release } = setUp();
    dispose = release;
    fire("pointerdown", 200, 200, { pointerId: 1, isPrimary: true });
    fire("pointerdown", 220, 210, { pointerId: 2, isPrimary: false });
    fire("pointerup", 220, 210, { pointerId: 2, isPrimary: false });
    fire("pointerup", 200, 200, { pointerId: 1, isPrimary: true });
    fire("pointerdown", 100, 100, { pointerId: 3, isPrimary: true });
    fire("pointerup", 100, 100, { pointerId: 3, isPrimary: true });
    expect(placed).toHaveBeenCalledTimes(1);
  });

  it("pointercancel のあとに、前の押下の位置で点が置かれない", () => {
    const { placed, fire, dispose: release } = setUp();
    dispose = release;
    fire("pointerdown", 200, 200, { pointerId: 1, isPrimary: true });
    fire("pointercancel", 200, 200, { pointerId: 1, isPrimary: true });
    fire("pointerup", 200, 200, { pointerId: 1, isPrimary: true });
    expect(placed).not.toHaveBeenCalled();
  });
});
