// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { BufferGeometry, Line, Object3D, Points, Scene, Sprite, type LineBasicMaterial, type PointsMaterial } from "three";
import { createGamepadWaypointLayer } from "../../src/panels/3d/gamepadWaypointLayer.ts";
import { refreshScene } from "../../src/panels/3d/sceneRefresher.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";

const header = (frame: string) => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: frame });
const identityRotation = { x: 0, y: 0, z: 0, w: 1 };

function pathMessage(positions: [number, number, number][], frame = "map") {
  return {
    header: header(frame),
    poses: positions.map(([x, y, z]) => ({ header: header(frame), pose: { position: { x, y, z }, orientation: identityRotation } })),
  };
}

function numberSprites(scene: Scene): Sprite[] {
  const sprites: Sprite[] = [];
  scene.traverse((object) => { if (object instanceof Sprite) sprites.push(object as Sprite); });
  return sprites;
}

function markerPositions(scene: Scene): number[][] {
  const positions: number[][] = [];
  scene.traverse((object) => {
    if (!(object instanceof Points)) return;
    const attribute = (object as Points<BufferGeometry, PointsMaterial>).geometry.getAttribute("position");
    for (let index = 0; index < attribute.count; index++) positions.push([attribute.getX(index), attribute.getY(index), attribute.getZ(index)]);
  });
  return positions;
}

function lineVertexCounts(scene: Scene): number[] {
  const counts: number[] = [];
  scene.traverse((object) => { if (object instanceof Line) counts.push((object as Line<BufferGeometry, LineBasicMaterial>).geometry.getAttribute("position").count); });
  return counts;
}

describe("ゲームパッドの waypoint の 3D 表示", () => {
  it("点の数と順に印と 1 始まりの番号を置き、順に線でつなぐ", () => {
    const scene = new Scene();
    const layer = createGamepadWaypointLayer(scene);

    expect(layer.update(pathMessage([[1, 0, 0], [2, 1, 0], [3, 3, 0.5]]))).toBe(true);

    expect(markerPositions(scene)).toEqual([[1, 0, 0], [2, 1, 0], [3, 3, 0.5]]);
    expect(numberSprites(scene).map((sprite) => sprite.name)).toEqual(["1", "2", "3"]);
    expect(lineVertexCounts(scene)).toEqual([3]);
    expect(layer.frame).toBe("map");
    layer.dispose();
  });

  it("点が減った Path を受けると表示も減る", () => {
    const scene = new Scene();
    const layer = createGamepadWaypointLayer(scene);
    layer.update(pathMessage([[1, 0, 0], [2, 0, 0], [3, 0, 0]]));

    layer.update(pathMessage([[1, 0, 0], [2, 0, 0]]));

    expect(markerPositions(scene)).toEqual([[1, 0, 0], [2, 0, 0]]);
    expect(numberSprites(scene).map((sprite) => sprite.name)).toEqual(["1", "2"]);
    expect(lineVertexCounts(scene)).toEqual([2]);
    layer.dispose();
  });

  it("空の Path では何も出さない", () => {
    const scene = new Scene();
    const layer = createGamepadWaypointLayer(scene);
    layer.update(pathMessage([[1, 0, 0], [2, 0, 0]]));

    expect(layer.update(pathMessage([]))).toBe(true);

    expect(markerPositions(scene)).toEqual([]);
    expect(numberSprites(scene)).toEqual([]);
    expect(lineVertexCounts(scene)).toEqual([]);
    expect(layer.frame).toBeUndefined();
    layer.dispose();
  });

  it("読めない値は false を返し、表示中の点を変えない", () => {
    const scene = new Scene();
    const layer = createGamepadWaypointLayer(scene);
    layer.update(pathMessage([[1, 0, 0]]));

    expect(layer.update({ poses: "x" })).toBe(false);
    expect(layer.update(undefined)).toBe(false);

    expect(numberSprites(scene)).toHaveLength(1);
    layer.dispose();
  });

  it("clear と dispose でシーンから外す", () => {
    const scene = new Scene();
    const layer = createGamepadWaypointLayer(scene);
    layer.update(pathMessage([[1, 0, 0], [2, 0, 0]]));

    layer.clear();
    expect(numberSprites(scene)).toEqual([]);
    expect(layer.frame).toBeUndefined();

    layer.update(pathMessage([[1, 0, 0]]));
    layer.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it("Path の frame から表示フレームへ TF で動かし、TF が無ければ隠して理由を出す", () => {
    const scene = new Scene();
    const layer = createGamepadWaypointLayer(scene);
    layer.update(pathMessage([[1, 0, 0]]));
    const tree = new TransformTree();
    tree.update({ transforms: [{ header: header("odom"), child_frame_id: "map", transform: { translation: { x: 10, y: 0, z: 0 }, rotation: identityRotation } }] }, true, Date.now());
    const reasons = new Map<string, string>();
    const refreshWith = (selectedFrame: string) => {
      refreshScene({
        transformTree: tree, selectedFrame, odometry: undefined, robot: new Object3D(), overlayGroup: new Object3D(),
        clouds: new Map(), paths: new Map(), gamepadWaypoints: layer, report: (key, reason) => { reasons.set(key, reason); },
      });
    };

    refreshWith("odom");
    expect(layer.object.visible).toBe(true);
    expect(layer.object.position.x).toBe(10);
    expect(reasons.get("gamepadWaypoints")).toBe("");

    refreshWith("lidar");
    expect(layer.object.visible).toBe(false);
    expect(reasons.get("gamepadWaypoints")).toBe("ゲームパッドの waypoint: map から lidar への TF がありません");
    layer.dispose();
  });
});
