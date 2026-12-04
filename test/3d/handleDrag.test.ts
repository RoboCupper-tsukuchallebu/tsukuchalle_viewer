// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Group, PerspectiveCamera, Vector3 } from "three";
import { attachHandleDragHandler, minimumGrabRadiusPixels, pickHandle } from "../../src/panels/3d/handleDrag.ts";
import { dragThresholdPixels } from "../../src/panels/3d/pointerThresholds.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";
import { registerDragHandles, setInitialPoseMode, type DragHandle, type DragHandleOwner } from "../../src/panels/3d/viewApi.ts";

const canvasRectangle = { left: 10, top: 20, width: 400, height: 400 };
const handleRadiusMeters = 0.2;
const identity = { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };

function createTransformTree(): TransformTree {
  const tree = new TransformTree();
  tree.update({ transforms: [{ header: { frame_id: "map" }, child_frame_id: "base_link", transform: identity }] }, true, 0);
  return tree;
}

function createCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 1, 0.05, 1000);
  camera.up.set(0, 0, 1);
  camera.position.set(0, -10, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  return camera;
}

/** map 座標の点が画面のどこ（clientX, clientY）に映るか。 */
function clientOf(camera: PerspectiveCamera, x: number, y: number, z = 0): { x: number; y: number } {
  const normalized = new Vector3(x, y, z).project(camera);
  return {
    x: canvasRectangle.left + ((normalized.x + 1) / 2) * canvasRectangle.width,
    y: canvasRectangle.top + ((1 - normalized.y) / 2) * canvasRectangle.height,
  };
}

function createOwner(handles: { x: number; y: number; height?: number }[]) {
  const items = handles.map((handle) => ({ x: handle.x, y: handle.y, radiusMeters: handleRadiusMeters, height: handle.height ?? 0, token: {} }));
  const owner = {
    handles: vi.fn((): readonly DragHandle[] => items),
    onPreview: vi.fn<DragHandleOwner["onPreview"]>(),
    onCommit: vi.fn<DragHandleOwner["onCommit"]>(),
    onCancel: vi.fn<DragHandleOwner["onCancel"]>(),
  } satisfies DragHandleOwner;
  return { ...owner, items };
}

type Fixture = ReturnType<typeof setUp>;

function setUp(options: { transformTree?: TransformTree } = {}) {
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => ({ ...canvasRectangle, right: 410, bottom: 420, x: 10, y: 20, toJSON: () => ({}) });
  const capture = { set: vi.fn(), release: vi.fn() };
  canvas.setPointerCapture = capture.set;
  canvas.releasePointerCapture = capture.release;
  canvas.hasPointerCapture = () => true;
  document.body.append(canvas);
  const camera = createCamera();
  const controls = { enabled: true };
  const overlayGroup = new Group();
  const report = vi.fn();
  const detach = attachHandleDragHandler(canvas, () => camera, controls, overlayGroup, options.transformTree ?? createTransformTree(), () => "map", report);
  // clickHandler / OrbitControls の代わり。つかんだときは、ここに pointerdown が届かない。
  const bubbledPointerDown = vi.fn();
  canvas.addEventListener("pointerdown", bubbledPointerDown);
  const fire = (type: string, point: { x: number; y: number }, init: PointerEventInit = {}) => {
    canvas.dispatchEvent(new PointerEvent(type, { clientX: point.x, clientY: point.y, pointerId: 1, isPrimary: true, pointerType: "mouse", button: 0, bubbles: true, cancelable: true, ...init }));
  };
  return { canvas, camera, controls, overlayGroup, report, detach, bubbledPointerDown, fire, capture };
}

let release: (() => void) | undefined;
let fixture: Fixture | undefined;

beforeEach(() => {
  document.body.replaceChildren();
});
afterEach(() => {
  setInitialPoseMode(false);
  fixture?.detach();
  release?.();
  fixture = undefined;
  release = undefined;
});

describe("目印をつかんで動かす", () => {
  it("つかんで離すと、つかんだ位置のずれを保った map 座標で onCommit が 1 回呼ばれる", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }, { x: 3, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, fire } = fixture;
    const grabbed = clientOf(camera, 3, 0);
    const target = clientOf(camera, 1, 2);

    // Act
    fire("pointerdown", { x: grabbed.x + 4, y: grabbed.y - 3 });
    fire("pointermove", { x: target.x + 4, y: target.y - 3 });
    fire("pointerup", { x: target.x + 4, y: target.y - 3 });

    // Assert
    expect(owner.onCommit).toHaveBeenCalledTimes(1);
    const [index, point] = owner.onCommit.mock.calls[0] ?? [Number.NaN, { x: Number.NaN, y: Number.NaN }];
    expect(index).toBe(1);
    expect(point.x).toBeCloseTo(1, 1);
    expect(point.y).toBeCloseTo(2, 1);
    expect(owner.onPreview).toHaveBeenCalled();
    expect(owner.onCancel).not.toHaveBeenCalled();
  });

  it("つかんだ pointerdown は OrbitControls・clickHandler へ渡さず、ドラッグ中はカメラを止めて、離したら元に戻す", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, bubbledPointerDown, capture } = fixture;
    const center = clientOf(camera, 0, 0);
    const moved = clientOf(camera, 1, 1);

    // Act・Assert
    fire("pointerdown", center);
    expect(bubbledPointerDown).not.toHaveBeenCalled();
    expect(controls.enabled).toBe(false);
    expect(capture.set).toHaveBeenCalledWith(1);
    fire("pointermove", moved);
    expect(controls.enabled).toBe(false);
    fire("pointerup", moved);
    expect(controls.enabled).toBe(true);
    expect(capture.release).toHaveBeenCalledWith(1);
  });

  it("はじめからカメラが止まっていれば、離したあとも止めたまま戻す", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    fixture.controls.enabled = false;
    const center = clientOf(fixture.camera, 0, 0);
    fixture.fire("pointerdown", center);
    fixture.fire("pointerup", center);
    expect(fixture.controls.enabled).toBe(false);
  });

  it("しきい値より動かさずに離したら、何も変えず、点も置かない（クリックと区別する）", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, fire, bubbledPointerDown } = fixture;
    const center = clientOf(camera, 0, 0);

    // Act
    fire("pointerdown", center);
    fire("pointermove", { x: center.x + dragThresholdPixels - 1, y: center.y });
    fire("pointerup", { x: center.x + dragThresholdPixels - 1, y: center.y });

    // Assert
    expect(owner.onPreview).not.toHaveBeenCalled();
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(owner.onCancel).not.toHaveBeenCalled();
    expect(bubbledPointerDown).not.toHaveBeenCalled();
  });

  it("つかんでいないところは何もせず、カメラ操作と点の配置にそのまま渡す", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, bubbledPointerDown, capture } = fixture;
    const away = clientOf(camera, 5, 5);

    // Act
    fire("pointerdown", away);
    fire("pointermove", { x: away.x + 50, y: away.y });
    fire("pointerup", { x: away.x + 50, y: away.y });

    // Assert
    expect(bubbledPointerDown).toHaveBeenCalledTimes(1);
    expect(controls.enabled).toBe(true);
    expect(capture.set).not.toHaveBeenCalled();
    expect(owner.onPreview).not.toHaveBeenCalled();
    expect(owner.onCommit).not.toHaveBeenCalled();
  });

  it("右ボタンでは、目印の上でもつかまない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    fixture.fire("pointerdown", clientOf(fixture.camera, 0, 0), { button: 2 });
    expect(fixture.bubbledPointerDown).toHaveBeenCalledTimes(1);
    expect(fixture.controls.enabled).toBe(true);
  });

  it("Escape で取り消すと onCancel が呼ばれ、そのあと離しても保存しない", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire } = fixture;
    const moved = clientOf(camera, 1, 1);

    // Act
    fire("pointerdown", clientOf(camera, 0, 0));
    fire("pointermove", moved);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    fire("pointerup", moved);

    // Assert
    expect(owner.onCancel).toHaveBeenCalledWith(0);
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(controls.enabled).toBe(true);
  });

  it("pointercancel で取り消すと onCancel が呼ばれる", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    fixture.fire("pointerdown", clientOf(fixture.camera, 0, 0));
    fixture.fire("pointermove", clientOf(fixture.camera, 1, 1));
    fixture.fire("pointercancel", clientOf(fixture.camera, 1, 1));
    expect(owner.onCancel).toHaveBeenCalledWith(0);
    expect(owner.onCommit).not.toHaveBeenCalled();
  });

  it("タッチはマウスより広くつかめる（指で押しやすい）", () => {
    // Arrange: 中心から 20 ピクセル離れた位置。マウスの最小半径より遠く、タッチの最小半径より近い。
    const grabDistance = 20;
    expect(grabDistance).toBeGreaterThan(minimumGrabRadiusPixels.mouse);
    expect(grabDistance).toBeLessThan(minimumGrabRadiusPixels.touch);
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const center = clientOf(fixture.camera, 0, 0);

    // Act
    fixture.fire("pointerdown", { x: center.x + grabDistance, y: center.y }, { pointerType: "mouse" });
    const mouseGrabbed = !fixture.controls.enabled;
    fixture.fire("pointerup", { x: center.x + grabDistance, y: center.y }, { pointerType: "mouse" });
    fixture.fire("pointerdown", { x: center.x + grabDistance, y: center.y }, { pointerType: "touch", pointerId: 2 });

    // Assert
    expect(mouseGrabbed).toBe(false);
    expect(fixture.controls.enabled).toBe(false);
  });

  it("TF が無いときは、つかまない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp({ transformTree: new TransformTree() });
    fixture.fire("pointerdown", clientOf(fixture.camera, 0, 0));
    expect(fixture.bubbledPointerDown).toHaveBeenCalledTimes(1);
    expect(fixture.controls.enabled).toBe(true);
  });

  it("初期位置の設定モード中は、点の上でもつかまず、pointerdown を初期位置の側へ渡す", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, bubbledPointerDown, capture } = fixture;
    const center = clientOf(camera, 0, 0);
    setInitialPoseMode(true);

    // Act
    fire("pointerdown", center);
    fire("pointermove", clientOf(camera, 1, 1));
    fire("pointerup", clientOf(camera, 1, 1));

    // Assert
    expect(bubbledPointerDown).toHaveBeenCalledTimes(1);
    expect(controls.enabled).toBe(true);
    expect(capture.set).not.toHaveBeenCalled();
    expect(owner.onPreview).not.toHaveBeenCalled();
    expect(owner.onCommit).not.toHaveBeenCalled();

    // モードを抜ければ、また動かせる。
    setInitialPoseMode(false);
    fire("pointerdown", center, { pointerId: 2 });
    expect(controls.enabled).toBe(false);
  });

  it("描いている高さの点をつかむ（ロボットの高さが変わっても、見えている点と当たり判定がずれない）", () => {
    // Arrange: 点は高さ 3 m に描かれている。高さ 0 の位置（ロボットの今の高さ）には何も見えない。
    const owner = createOwner([{ x: 0, y: 0, height: 3 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, bubbledPointerDown } = fixture;
    const atRobotHeight = clientOf(camera, 0, 0, 0);
    const atDrawnHeight = clientOf(camera, 0, 0, 3);
    expect(Math.hypot(atRobotHeight.x - atDrawnHeight.x, atRobotHeight.y - atDrawnHeight.y)).toBeGreaterThan(minimumGrabRadiusPixels.touch);

    // Act・Assert: 描いてある位置は掴め、ロボットの高さの位置は掴めない。
    fire("pointerdown", atRobotHeight);
    expect(controls.enabled).toBe(true);
    expect(bubbledPointerDown).toHaveBeenCalledTimes(1);
    fire("pointerup", atRobotHeight);
    fire("pointerdown", atDrawnHeight);
    expect(controls.enabled).toBe(false);
  });

  it("確定するとき、つかんだ点が一覧から変わっていたら、別の点を動かさずに取り消す", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, fire } = fixture;
    fire("pointerdown", clientOf(camera, 0, 0));
    fire("pointermove", clientOf(camera, 1, 1));

    // Act: ドラッグ中に一覧が変わり、同じ番号が別の点になる。
    const replacement = { x: 0, y: 0, radiusMeters: handleRadiusMeters, height: 0, token: {} };
    owner.items.splice(0, 1, replacement);
    fire("pointerup", clientOf(camera, 1, 1));

    // Assert
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(owner.onCancel).toHaveBeenCalledWith(0);
  });

  it("ドラッグの途中で初期位置の設定モードに入ったら取り消し、離してもカメラの停止を解かない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire } = fixture;
    fire("pointerdown", clientOf(camera, 0, 0));
    fire("pointermove", clientOf(camera, 1, 1));

    setInitialPoseMode(true);
    controls.enabled = false;
    fire("pointerup", clientOf(camera, 1, 1));

    expect(owner.onCancel).toHaveBeenCalledWith(0);
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(controls.enabled).toBe(false);
  });

  it("pointer を捕まえ損ねて離す知らせが届かなくても、新しい押下でつかみ直せる", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, canvas } = fixture;
    fire("pointerdown", clientOf(camera, 0, 0));
    canvas.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }));
    expect(controls.enabled).toBe(true);
    fire("pointerdown", clientOf(camera, 0, 0));
    expect(controls.enabled).toBe(false);
  });

  it("オーバーレイが隠れている（表示フレームへの TF が無い）ときは、つかまない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    fixture.overlayGroup.visible = false;
    fixture.fire("pointerdown", clientOf(fixture.camera, 0, 0));
    expect(fixture.controls.enabled).toBe(true);
  });

  it("解除したあとは反応しない。ドラッグ中の解除は onCancel を呼ぶ", () => {
    // Arrange
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, detach } = fixture;
    fire("pointerdown", clientOf(camera, 0, 0));
    fire("pointermove", clientOf(camera, 1, 1));

    // Act
    detach();
    fire("pointerdown", clientOf(camera, 0, 0), { pointerId: 3 });

    // Assert
    expect(owner.onCancel).toHaveBeenCalledWith(0);
    expect(controls.enabled).toBe(true);
  });
});

describe("2 本指の操作", () => {
  const touch = (pointerId: number, isPrimary: boolean) => ({ pointerType: "touch", pointerId, isPrimary });

  it("ピンチの 1 本目が点の近くでも、2 本目の指が押された時点で取り消し、位置は元のまま。全部の指が離れるまでカメラは止め、離れたら戻す", () => {
    // Arrange: 1 本目の指で点をつかみ、しきい値を超えて動かしたあと。
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, bubbledPointerDown } = fixture;
    const center = clientOf(camera, 0, 0);
    const moved = clientOf(camera, 1, 1);
    fire("pointerdown", center, touch(1, true));
    fire("pointermove", moved, touch(1, true));
    expect(owner.onPreview).toHaveBeenCalled();

    // Act: 2 本目の指。
    fire("pointerdown", clientOf(camera, 5, 5), touch(2, false));
    fire("pointermove", clientOf(camera, 2, 2), touch(1, true));
    fire("pointerup", clientOf(camera, 2, 2), touch(1, true));

    // Assert: 確定しない。2 本目の pointerdown はカメラ（OrbitControls）に渡さず、1 本残っている間はカメラを止めたままにする。
    expect(owner.onCancel).toHaveBeenCalledWith(0);
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(controls.enabled).toBe(false);
    expect(bubbledPointerDown).not.toHaveBeenCalled();
    fire("pointerup", clientOf(camera, 5, 5), touch(2, false));
    expect(controls.enabled).toBe(true);
  });

  it("ドラッグを始める前に 2 本目が押されたら、何も変えず、そのあとの動きでも点を動かさない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire } = fixture;
    fire("pointerdown", clientOf(camera, 0, 0), touch(1, true));
    fire("pointerdown", clientOf(camera, 5, 5), touch(2, false));
    fire("pointermove", clientOf(camera, 2, 2), touch(1, true));
    expect(controls.enabled, "指が残っている間は止めたまま").toBe(false);
    fire("pointerup", clientOf(camera, 2, 2), touch(1, true));
    fire("pointerup", clientOf(camera, 5, 5), touch(2, false));

    expect(owner.onPreview).not.toHaveBeenCalled();
    expect(owner.onCommit).not.toHaveBeenCalled();
    expect(owner.onCancel).not.toHaveBeenCalled();
    expect(controls.enabled).toBe(true);
  });

  it("1 本目の指でカメラを回している最中に、2 本目の指が点に触れても、点はつかまない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    const { camera, controls, fire, bubbledPointerDown } = fixture;
    fire("pointerdown", clientOf(camera, 5, 5), touch(1, true));
    fire("pointerdown", clientOf(camera, 0, 0), touch(2, false));
    fire("pointermove", clientOf(camera, 1, 1), touch(2, false));
    fire("pointerup", clientOf(camera, 1, 1), touch(2, false));

    expect(bubbledPointerDown).toHaveBeenCalledTimes(2);
    expect(controls.enabled).toBe(true);
    expect(owner.onPreview).not.toHaveBeenCalled();
    expect(owner.onCommit).not.toHaveBeenCalled();
  });

  it("isPrimary でなくなった指（先に押された指が残っている）では、isPrimary が真でもつかまない", () => {
    const owner = createOwner([{ x: 0, y: 0 }]);
    release = registerDragHandles(owner);
    fixture = setUp();
    fixture.fire("pointerdown", clientOf(fixture.camera, 5, 5), touch(1, true));
    fixture.fire("pointerdown", clientOf(fixture.camera, 0, 0), touch(2, true));
    expect(fixture.controls.enabled).toBe(true);
  });
});

describe("pickHandle", () => {
  it("重なっているときは中心に近い方を選ぶ", () => {
    const camera = createCamera();
    const handles = [{ x: 0, y: 0, radiusMeters: handleRadiusMeters, height: 0, token: {} }, { x: 0.1, y: 0, radiusMeters: handleRadiusMeters, height: 0, token: {} }];
    const nearFirst = pickHandle(handles, new Group(), camera, canvasRectangle, clientOf(camera, 0.02, 0), minimumGrabRadiusPixels.touch);
    const nearSecond = pickHandle(handles, new Group(), camera, canvasRectangle, clientOf(camera, 0.08, 0), minimumGrabRadiusPixels.touch);
    expect(nearFirst).toBe(0);
    expect(nearSecond).toBe(1);
    const far = pickHandle([{ x: 0, y: 0, radiusMeters: handleRadiusMeters, height: 0, token: {} }], new Group(), camera, canvasRectangle, { x: 0, y: 0 }, minimumGrabRadiusPixels.touch);
    expect(far).toBeUndefined();
  });

  it("カメラの後ろにある点はつかめない", () => {
    const camera = createCamera();
    const picked = pickHandle([{ x: 0, y: -50, radiusMeters: handleRadiusMeters, height: 0, token: {} }], new Group(), camera, canvasRectangle, { x: 210, y: 220 }, 1000);
    expect(picked).toBeUndefined();
  });
});
