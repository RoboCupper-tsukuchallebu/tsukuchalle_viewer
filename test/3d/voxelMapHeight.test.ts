import { describe, expect, test } from "vitest";
import { estimateGroundHeight, estimateTypicalHeight } from "../../src/panels/3d/mapHeight.ts";

// 間引いた保存地図（/viewer/map_cloud、tsukuchalle_description Issue #17）でも初期位置の z が決まることを確かめる。
// 地図は lightnav（small_gicp の voxelgrid_sampling）と relay と同じ作り方にする:
// 添字は floor(p / leaf)、格子の原点は 0、ボクセルごとに重心を 1 点出す。

type Point = readonly [number, number, number];

const rawSpacingMeters = 0.05;
const mapHalfWidthMeters = 6;
const groundHeightMeters = 40;

function downsampleToVoxelCentroids(points: readonly Point[], leafMeters: number): Float32Array {
  const sums = new Map<string, { x: number; y: number; z: number; count: number }>();
  for (const [x, y, z] of points) {
    const key = [x, y, z].map((value) => Math.floor(value / leafMeters)).join(",");
    const sum = sums.get(key) ?? { x: 0, y: 0, z: 0, count: 0 };
    sums.set(key, { x: sum.x + x, y: sum.y + y, z: sum.z + z, count: sum.count + 1 });
  }
  return new Float32Array([...sums.values()].flatMap((sum) => [sum.x / sum.count, sum.y / sum.count, sum.z / sum.count]));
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

// 0.2 m は relay の地図の既定。0.4・0.5 m は仕様レビュー（description #17 の H1・M5）が挙げた、実際に点が減る粗さ。
const voxelSizesMeters = [0.2, 0.4, 0.5] as const;
// ボクセルの境界（0.2 の倍数かつ 0.4・0.5 の倍数を含む）と、ボクセルの中ほどの位置。
const clickPositions = [
  { x: 0, y: 0 },
  { x: 2, y: -2 },
  { x: 0.1, y: 0.3 },
  { x: -1.25, y: 2.75 },
] as const;

describe.each(voxelSizesMeters)("%s m で間引いた地図から地面の高さを決める", (leafMeters) => {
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
