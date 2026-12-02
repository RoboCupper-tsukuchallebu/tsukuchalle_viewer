import { describe, expect, it } from "vitest";
import { Group, Line, Points, Scene, Vector3 } from "three";
import fixtures from "../fixtures/rosMessages.json";
import { createChannelDecoder } from "../../src/decoding/channelDecoder.ts";
import {
  formatArcCandidates, formatFollowStatus, formatObstacleDebug, formatVelocityCommand, isInPlaceRotation,
  predictedPathPoints, predictedTurnRadians, readArcCandidates, readPoseStamped, readVelocityCommand, waypointPoseIndices,
} from "../../src/panels/3d/navigationDebugData.ts";
import { createNavigationDebugLayer } from "../../src/panels/3d/navigationDebugLayer.ts";
import { createPathLayer } from "../../src/panels/3d/pathLayer.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";

const header = (frame: string) => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: frame });
const quarterTurn = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
const poseStamped = { header: header("map"), pose: { position: { x: 1, y: 2, z: 0 }, orientation: quarterTurn } };
const twist = (linear: number, angular: number) => ({ linear: { x: linear, y: 0, z: 0 }, angular: { x: 0, y: 0, z: angular } });

function lineMarker(points: [number, number][], options: { feasible: boolean; width: number; reason: string }) {
  return {
    header: header("base_footprint"), ns: options.reason, id: 0, type: 4, action: 0,
    scale: { x: options.width, y: 0, z: 0 }, color: { r: options.feasible ? 0 : 1, g: options.feasible ? 1 : 0, b: 0, a: 1 },
    points: points.map(([x, y]) => ({ x, y, z: 0 })),
  };
}
const deleteAll = { header: header("base_footprint"), ns: "", id: 0, type: 0, action: 3, points: [] };
const stateText = { header: header("base_footprint"), ns: "state", id: 0, type: 9, action: 0, text: "BLOCKED: obstacle or no feasible arc", points: [] };
const arcMessage = { markers: [
  deleteAll,
  lineMarker([[0, 0], [1, 0.1]], { feasible: true, width: 0.08, reason: "feasible" }),
  lineMarker([[0, 0], [1, -0.1]], { feasible: true, width: 0.025, reason: "feasible" }),
  lineMarker([[0, 0], [1, 0.5]], { feasible: false, width: 0.025, reason: "collision" }),
  stateText,
] };

describe("走行のデバッグ表示で読む値", () => {
  it("/lightnav/pose の位置と向きを読む", () => {
    const pose = readPoseStamped(poseStamped);
    expect(pose).toMatchObject({ frame: "map", x: 1, y: 2 });
    expect(pose?.yawRadians).toBeCloseTo(Math.PI / 2);
    expect(readPoseStamped({ header: header("map"), pose: { position: { x: NaN, y: 0, z: 0 }, orientation: quarterTurn } })).toBeUndefined();
  });

  it("Twist と VelocityCommand（twist の中）の両方を読む", () => {
    expect(readVelocityCommand(twist(0.3, -0.2))).toEqual({ linearMps: 0.3, angularRps: -0.2 });
    expect(readVelocityCommand({ header: header("base_footprint"), twist: twist(0, 0.8), is_hard_stop: false })).toEqual({ linearMps: 0, angularRps: 0.8 });
    expect(readVelocityCommand({})).toBeUndefined();
  });

  it("その場旋回では通り道が原点から動かず、回る角度を弧で出す", () => {
    const spin = { linearMps: 0, angularRps: 0.8 };
    expect(isInPlaceRotation(spin)).toBe(true);
    expect(predictedPathPoints(spin).every(([x, y]) => x === 0 && Math.abs(y) < 1e-12)).toBe(true);
    expect(predictedTurnRadians(spin)).toBeCloseTo(1.6);
    expect(predictedTurnRadians({ linearMps: 0, angularRps: 10 })).toBeCloseTo(2 * Math.PI);
    expect(formatVelocityCommand("速度指令", twist(0, 0.8))).toBe("速度指令: 前後 0.00 m/s（停止） / 角速度 0.80 rad/s（左回り）（その場旋回）");
  });

  it("直進では 2 秒先までまっすぐ、曲がるときは曲がる側へ寄る", () => {
    expect(predictedPathPoints({ linearMps: 0.5, angularRps: 0 }).at(-1)).toEqual([1, 0]);
    const left = predictedPathPoints({ linearMps: 0.5, angularRps: 0.5 }).at(-1);
    expect(left?.[1]).toBeGreaterThan(0);
    expect(isInPlaceRotation({ linearMps: 0.5, angularRps: 0.5 })).toBe(false);
  });

  it("follow_status の状態と層を名前で出す", () => {
    const text = formatFollowStatus({
      header: header("map"), state: 4, active_layer: 1, session_id: 1, path_id: 2, closest_index: 3,
      remaining_distance_m: 3.5, path_deviation_m: 0.25, commanded_linear_mps: 0, commanded_angular_rps: 0.8, is_stuck: false,
    });
    expect(text).toBe("追従: BLOCKED (4) / 層 LAYER_AVOID (1) / 経路から 0.25 m / 残り 3.50 m / 指令 v 0.00 m/s w 0.80 rad/s / stuck いいえ");
    expect(formatFollowStatus(undefined)).toBe("追従: データなし");
  });

  it("obstacle_status に古い入力を足して出す", () => {
    const value = { is_stop_zone_occupied: true, is_slow_zone_occupied: true, is_input_stale: true, stale_sources: ["points", "tf:velodyne"], nearest_distance_m: 0.42 };
    expect(formatObstacleDebug(value)).toBe("障害物: stop: 占有 / slow: 占有 / 最近傍: 0.42 m / 入力が古い（points, tf:velodyne）");
  });

  it("arc_candidates の線を、実行可能・選択・却下に分けて読む", () => {
    const candidates = readArcCandidates(arcMessage);
    expect(candidates?.frame).toBe("base_footprint");
    expect(candidates?.lines.map((line) => [line.isFeasible, line.isSelected, line.reason])).toEqual([
      [true, true, "feasible"], [true, false, "feasible"], [false, false, "collision"],
    ]);
    expect(formatArcCandidates(arcMessage)).toBe("回避の候補: 3 本（実行可能 2、選択あり、却下の理由 collision） / BLOCKED: obstacle or no feasible arc");
    expect(formatArcCandidates({ markers: [deleteAll] })).toBe("回避の候補: なし（回避していない）");
  });

  it("PathWithId の waypoint_indices（実バイト列では Uint32Array）を経路の点の番号にする", () => {
    const decoder = createChannelDecoder({ encoding: "cdr", schema: fixtures.pathWithId.schema });
    if (!decoder.isDecodable) throw new Error(decoder.reason);
    const value = decoder.decode(Uint8Array.from(Buffer.from(fixtures.pathWithId.hex, "hex"))) as { waypoint_indices: ArrayLike<number> };
    const expected = Array.from(value.waypoint_indices);
    expect(expected.length).toBeGreaterThan(0);
    expect(waypointPoseIndices(value, 1000)).toEqual(expected);
    expect(waypointPoseIndices({ waypoint_indices: new Uint32Array([0, 2, 9]) }, 3)).toEqual([0, 2]);
    expect(waypointPoseIndices({}, 3)).toEqual([]);
  });
});

describe("走行のデバッグ表示の 3D", () => {
  it("姿勢・速度指令・回避の候補を置き、TF が無いものは理由を返す", () => {
    const scene = new Scene();
    const layer = createNavigationDebugLayer(scene);
    const tree = new TransformTree();
    tree.update({ transforms: [{ header: header("map"), child_frame_id: "base_footprint", transform: { translation: { x: 1, y: 2, z: 0 }, rotation: quarterTurn } }] }, false, Date.now());

    expect(layer.updatePose(poseStamped)).toBe(true);
    expect(layer.updateCommand(twist(0, 0.8))).toBe(true);
    expect(layer.updateArcCandidates(arcMessage)).toBe(true);

    expect(layer.applyTransforms(tree, "map")).toEqual([]);
    expect(layer.applyTransforms(tree, "odom")).toEqual([
      "ロボットの姿勢: map から odom への TF がありません",
      "回避の候補: base_footprint から odom への TF がありません",
    ]);
    const lineCount = (() => { let count = 0; scene.traverse((object) => { if (object instanceof Line) count++; }); return count; })();
    // 通り道 1 + その場旋回の弧 1 + 候補 3（矢印の軸も Line なので 1 足す）。
    expect(lineCount).toBe(6);
    layer.clear();
    expect(layer.applyTransforms(tree, "map")).toEqual([]);
    layer.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it("base_footprint の TF が無いときは、回避の候補と障害物を /lightnav/pose で置き、そう書く", () => {
    const scene = new Scene();
    const layer = createNavigationDebugLayer(scene);
    const emptyTree = new TransformTree();
    layer.updatePose(poseStamped);
    layer.updateArcCandidates(arcMessage);

    expect(layer.applyTransforms(emptyTree, "map")).toEqual(["回避の候補: base_footprint の TF が無いので /lightnav/pose で置いています"]);
    const grid = new Group();
    expect(layer.placeInRobotFrame(grid, "base_footprint", emptyTree, "map")).toBe("pose");
    expect(grid.visible).toBe(true);
    expect(grid.position.toArray()).toEqual([1, 2, 0]);
    // 車体の前（+x）は、pose の向き（左に 90 度）で map の +y になる。
    const forward = new Vector3(1, 0, 0).applyQuaternion(grid.quaternion);
    expect(forward.x).toBeCloseTo(0);
    expect(forward.y).toBeCloseTo(1);
    // 車体のフレームでなければ、pose では置かない。
    expect(layer.placeInRobotFrame(grid, "velodyne", emptyTree, "map")).toBe("none");
    expect(grid.visible).toBe(false);
    // pose の frame から表示フレームへの TF も無ければ置かない。
    expect(layer.placeInRobotFrame(grid, "base_footprint", emptyTree, "odom")).toBe("none");
    layer.dispose();
  });

  it("走行経路に waypoint の印を、経路の線の子として置く", () => {
    const scene = new Scene();
    const paths = createPathLayer(scene, () => {});
    const poses = [0, 1, 2, 3].map((x) => ({ header: header("map"), pose: { position: { x, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }));
    expect(paths.update("missionPath", { header: header("map"), path: { header: header("map"), poses }, waypoint_indices: new Uint32Array([1, 3]) })).toBe(true);
    const markers = paths.paths.get("missionPath")?.line.children[0];
    expect(markers).toBeInstanceOf(Points);
    expect((markers as Points).geometry.getAttribute("position").count).toBe(2);
    paths.remove("missionPath");
  });
});
