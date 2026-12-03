import { describe, expect, test } from "vitest";
import { estimateGroundHeight, estimateTypicalHeight } from "../../src/panels/3d/mapHeight.ts";

// 間引いた保存地図（/viewer/map_cloud、tsukuchalle_description Issue #17）でも初期位置の z が決まることを確かめる。
// 実際の間引きは 2 段:
//   1 段目: lightnav（small_gicp の voxelgrid_sampling）が 0.2 m で間引く。
//           添字は floor(p / leaf)、格子の原点は 0、ボクセルごとに重心を 1 点出す。
//           出力の並びは、ボクセルの添字を z・y・x の順に並べ替えたもの。
//   2 段目: tsukuchalle_pointcloud の VoxelGrid（src/plugins/voxel_grid_cpu.cpp）が 0.4 m で間引く。
//           各ボクセルで入力の通し番号が最小の点を、そのまま残す（重心は取らない）。
// README の根拠は 2 段の試験（downsampleLikeLightnavThenVoxelGrid を使う方）。
// 重心 1 段だけの試験（downsampleToVoxelCentroids を使う方）は、1 段目だけの性質を確かめるために残している。

type Point = readonly [number, number, number];

const rawSpacingMeters = 0.05;
const mapHalfWidthMeters = 6;
const groundHeightMeters = 40;
const lightnavLeafMeters = 0.2;
const voxelGridLeafMeters = 0.4;

function downsampleToVoxelCentroids(points: readonly Point[], leafMeters: number): Float32Array {
  const sums = new Map<string, { x: number; y: number; z: number; count: number }>();
  for (const [x, y, z] of points) {
    const key = [x, y, z].map((value) => Math.floor(value / leafMeters)).join(",");
    const sum = sums.get(key) ?? { x: 0, y: 0, z: 0, count: 0 };
    sums.set(key, { x: sum.x + x, y: sum.y + y, z: sum.z + z, count: sum.count + 1 });
  }
  return new Float32Array([...sums.values()].flatMap((sum) => [sum.x / sum.count, sum.y / sum.count, sum.z / sum.count]));
}

interface VoxelCentroid {
  readonly indexX: number;
  readonly indexY: number;
  readonly indexZ: number;
  readonly sumX: number;
  readonly sumY: number;
  readonly sumZ: number;
  readonly count: number;
}

/** 1 段目: small_gicp の voxelgrid_sampling と同じ。重心を出し、ボクセルの添字を z・y・x の順に並べる。座標は float32。 */
function downsampleLikeLightnav(points: readonly Point[], leafMeters: number): Float32Array {
  const inverseLeaf = 1 / leafMeters;
  const voxels = new Map<string, VoxelCentroid>();
  for (const point of points) {
    const [x, y, z] = point.map(Math.fround) as [number, number, number];
    const indexX = Math.floor(x * inverseLeaf);
    const indexY = Math.floor(y * inverseLeaf);
    const indexZ = Math.floor(z * inverseLeaf);
    const key = `${indexX},${indexY},${indexZ}`;
    const previous = voxels.get(key) ?? { indexX, indexY, indexZ, sumX: 0, sumY: 0, sumZ: 0, count: 0 };
    voxels.set(key, { ...previous, sumX: previous.sumX + x, sumY: previous.sumY + y, sumZ: previous.sumZ + z, count: previous.count + 1 });
  }
  const ordered = [...voxels.values()].sort((first, second) => first.indexZ - second.indexZ || first.indexY - second.indexY || first.indexX - second.indexX);
  return new Float32Array(ordered.flatMap((voxel) => [voxel.sumX / voxel.count, voxel.sumY / voxel.count, voxel.sumZ / voxel.count]));
}

/** 2 段目: tsukuchalle_pointcloud の VoxelGrid と同じ。各ボクセルで通し番号が最小の（= 先に出てくる）点を、そのまま残す。 */
function keepFirstPointPerVoxel(cloud: Float32Array, leafMeters: number): Float32Array {
  const openedVoxels = new Set<string>();
  const kept: number[] = [];
  for (let offset = 0; offset < cloud.length; offset += 3) {
    const [x, y, z] = [cloud[offset], cloud[offset + 1], cloud[offset + 2]] as [number, number, number];
    const key = [x, y, z].map((value) => Math.floor(value / leafMeters)).join(",");
    if (openedVoxels.has(key)) continue;
    openedVoxels.add(key);
    kept.push(x, y, z);
  }
  return new Float32Array(kept);
}

function downsampleLikeLightnavThenVoxelGrid(points: readonly Point[]): Float32Array {
  return keepFirstPointPerVoxel(downsampleLikeLightnav(points, lightnavLeafMeters), voxelGridLeafMeters);
}

function gridCoordinates(): number[] {
  const count = Math.round((2 * mapHalfWidthMeters) / rawSpacingMeters);
  return Array.from({ length: count + 1 }, (_unused, index) => -mapHalfWidthMeters + index * rawSpacingMeters);
}

function sampleGround(heightAt: (x: number, y: number) => number): Point[] {
  const coordinates = gridCoordinates();
  return coordinates.flatMap((x) => coordinates.map((y): Point => [x, y, heightAt(x, y)]));
}

/** x = wallX の位置に立つ高さ 3 m の壁（地面から上）。 */
function sampleWall(wallX: number): Point[] {
  const coordinates = gridCoordinates();
  const heights = Array.from({ length: 60 }, (_unused, index) => groundHeightMeters + rawSpacingMeters * (index + 1));
  return coordinates.flatMap((y) => heights.map((z): Point => [wallX, y, z]));
}

function pointCount(positions: Float32Array): number {
  return positions.length / 3;
}

// 0.2 m は lightnav の既定（visualization_voxel_m）。0.4・0.5 m は仕様レビュー（description #17 の H1・M5）が挙げた、実際に点が減る粗さ。
const voxelSizesMeters = [0.2, 0.4, 0.5] as const;
// ボクセルの境界（0.2 の倍数かつ 0.4・0.5 の倍数を含む）と、ボクセルの中ほどの位置。
const clickPositions = [
  { x: 0, y: 0 },
  { x: 2, y: -2 },
  { x: 0.1, y: 0.3 },
  { x: -1.25, y: 2.75 },
] as const;

describe.each(voxelSizesMeters)("重心 1 段（%s m）で間引いた地図から地面の高さを決める", (leafMeters) => {
  test("平らな地面では、地面の高さそのものを返す", () => {
    const map = downsampleToVoxelCentroids(sampleGround(() => groundHeightMeters), leafMeters);

    for (const { x, y } of clickPositions) {
      expect(estimateGroundHeight(map, pointCount(map), x, y)).toBeCloseTo(groundHeightMeters, 4);
    }
  });

  test("近くに壁があっても、地面の高さを返す（重心で持ち上がった壁際のボクセルに引っぱられない）", () => {
    const wallX = 0.6;
    const map = downsampleToVoxelCentroids([...sampleGround(() => groundHeightMeters), ...sampleWall(wallX)], leafMeters);

    for (const { x, y } of clickPositions) {
      expect(estimateGroundHeight(map, pointCount(map), x, y)).toBeCloseTo(groundHeightMeters, 4);
    }
  });

  test("坂では、クリックした位置の高さとの差が 0.15 m 以内", () => {
    const slope = 0.1;
    const heightAt = (x: number) => groundHeightMeters + slope * x;
    const map = downsampleToVoxelCentroids(sampleGround(heightAt), leafMeters);

    for (const { x, y } of clickPositions) {
      const height = estimateGroundHeight(map, pointCount(map), x, y);
      expect(height).toBeDefined();
      expect(Math.abs((height ?? Number.NaN) - heightAt(x))).toBeLessThanOrEqual(0.15);
    }
  });

  test("地図全体の高さの中央値も地面の高さになる", () => {
    const map = downsampleToVoxelCentroids(sampleGround(() => groundHeightMeters), leafMeters);

    expect(estimateTypicalHeight(map, pointCount(map))).toBeCloseTo(groundHeightMeters, 4);
  });
});

describe("lightnav の 0.2 m の重心 → VoxelGrid の 0.4 m（通し番号が最小の点）の 2 段で間引いた地図から地面の高さを決める", () => {
  const wallX = 0.6;

  /** 壁の足元の 0.4 m 四方（x が壁をはさむ範囲）だけ地面の点が無い（物の陰で見えていない）地面。 */
  function sampleGroundWithoutWallFoot(): Point[] {
    return sampleGround(() => groundHeightMeters).filter(([x]) => Math.abs(x - wallX) >= voxelGridLeafMeters);
  }

  test("2 段目で点が減っている", () => {
    const points = sampleGround(() => groundHeightMeters);
    const firstStage = downsampleLikeLightnav(points, lightnavLeafMeters);
    const secondStage = keepFirstPointPerVoxel(firstStage, voxelGridLeafMeters);

    expect(pointCount(secondStage)).toBeLessThan(pointCount(firstStage));
  });

  test("平らな地面では、地面の高さそのものを返す", () => {
    const map = downsampleLikeLightnavThenVoxelGrid(sampleGround(() => groundHeightMeters));

    for (const { x, y } of clickPositions) {
      expect(estimateGroundHeight(map, pointCount(map), x, y)).toBeCloseTo(groundHeightMeters, 4);
    }
  });

  test("近くに壁があっても、地面の高さを返す", () => {
    const map = downsampleLikeLightnavThenVoxelGrid([...sampleGround(() => groundHeightMeters), ...sampleWall(wallX)]);

    for (const { x, y } of clickPositions) {
      expect(estimateGroundHeight(map, pointCount(map), x, y)).toBeCloseTo(groundHeightMeters, 4);
    }
  });

  test("壁の足元の地面が見えず、壁の点が残るボクセルがあっても、地面の高さを返す", () => {
    const map = downsampleLikeLightnavThenVoxelGrid([...sampleGroundWithoutWallFoot(), ...sampleWall(wallX)]);
    const footPoints = Array.from({ length: pointCount(map) }, (_unused, index) => [map[index * 3], map[index * 3 + 1], map[index * 3 + 2]] as const).filter(
      ([x, y]) => Math.abs((x ?? Number.NaN) - wallX) < voxelGridLeafMeters && Math.abs(y ?? Number.NaN) < 1,
    );

    // 試験の前提: 壁の足元には壁の点しか残っていない（z が地面より高い点だけ）。
    expect(footPoints.length).toBeGreaterThan(0);
    expect(footPoints.every(([, , z]) => (z ?? Number.NaN) > groundHeightMeters)).toBe(true);
    for (const { x, y } of clickPositions) {
      expect(estimateGroundHeight(map, pointCount(map), x, y)).toBeCloseTo(groundHeightMeters, 4);
    }
  });

  test("坂では、クリックした位置の高さとの差が 0.15 m 以内", () => {
    const slope = 0.1;
    const heightAt = (x: number) => groundHeightMeters + slope * x;
    const map = downsampleLikeLightnavThenVoxelGrid(sampleGround(heightAt));

    for (const { x, y } of clickPositions) {
      const height = estimateGroundHeight(map, pointCount(map), x, y);
      expect(height).toBeDefined();
      expect(Math.abs((height ?? Number.NaN) - heightAt(x))).toBeLessThanOrEqual(0.15);
    }
  });

  test("地図全体の高さの中央値も地面の高さになる", () => {
    const map = downsampleLikeLightnavThenVoxelGrid(sampleGround(() => groundHeightMeters));

    expect(estimateTypicalHeight(map, pointCount(map))).toBeCloseTo(groundHeightMeters, 4);
  });
});
