import { Group, Object3D } from "three";
import { expect, it, vi } from "vitest";
import { refreshScene } from "../../src/panels/3d/sceneRefresher.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";
import type { GamepadWaypointLayer } from "../../src/panels/3d/gamepadWaypointLayer.ts";

function refresh(tree: TransformTree, selectedFrame: string, object: Object3D) {
  const report = vi.fn();
  refreshScene({
    transformTree: tree,
    selectedFrame,
    odometry: undefined,
    robot: new Object3D(),
    overlayGroup: new Group(),
    clouds: new Map(),
    paths: new Map(),
    gamepadWaypoints: { frame: "", object: new Object3D() } as unknown as GamepadWaypointLayer,
    fullMapEntries: [{ key: "fullMap", label: "地図ファイル", frame: "map", object }],
    report,
  });
  return report;
}

it("表示フレームが map なら、TF が 1 つも無くても map frame の地図ファイルの層は見える", () => {
  const object = new Object3D();

  const report = refresh(new TransformTree(), "map", object);

  expect(object.visible).toBe(true);
  expect(report).toHaveBeenCalledWith("fullMap", "");
});

it("map への TF が無い別のフレームを選んでいると、層は隠れ、理由を出す", () => {
  const tree = new TransformTree();
  tree.update({ transforms: [{ header: { frame_id: "odom" }, child_frame_id: "base_link", transform: { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }] }, false, 0);
  const object = new Object3D();

  const report = refresh(tree, "odom", object);

  expect(object.visible).toBe(false);
  expect(report).toHaveBeenCalledWith("fullMap", "地図ファイル: map から odom への TF がありません");
});

it("map から表示フレームへの TF があれば、その位置に置く", () => {
  const tree = new TransformTree();
  tree.update({ transforms: [{ header: { frame_id: "map" }, child_frame_id: "odom", transform: { translation: { x: 5, y: 6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }] }, true, 0);
  const object = new Object3D();

  refresh(tree, "odom", object);

  expect(object.visible).toBe(true);
  expect(object.position.x).toBe(-5);
  expect(object.position.y).toBe(-6);
});
