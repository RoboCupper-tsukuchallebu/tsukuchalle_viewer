import { describe, expect, test } from "vitest";
import { intersectHorizontalPlane, pickOnTerrain } from "../../src/panels/3d/horizontalPlane.ts";
import { estimateGroundHeight, estimateTypicalHeight, groundHeightSearch } from "../../src/panels/3d/mapHeight.ts";

const downwardRay = { origin: { x: 1, y: 2, z: 10 }, direction: { x: 0.5, y: 0, z: -1 } };

describe("水平な平面との交差", () => {
  test("指定した高さの平面と交わる点を返す", () => {
    expect(intersectHorizontalPlane(downwardRay, 0)).toEqual({ x: 6, y: 2 });
    expect(intersectHorizontalPlane(downwardRay, 4)).toEqual({ x: 4, y: 2 });
  });

  test("平行な光線と、平面が視線の後方にあるときは undefined", () => {
    expect(intersectHorizontalPlane({ origin: { x: 0, y: 0, z: 1 }, direction: { x: 1, y: 0, z: 0 } }, 0)).toBeUndefined();
    expect(intersectHorizontalPlane(downwardRay, 20)).toBeUndefined();
  });

  test("地形の高さに合わせて平面を取り直し、その場所の高さで交差する", () => {
    // x が大きいほど高い坂: 高さ = 0.5 * (x - 1)
    const slope = (x: number) => 0.5 * (x - 1);

    const picked = pickOnTerrain(downwardRay, 0, (x) => slope(x));

    expect(picked).toBeDefined();
    expect(picked?.planeHeight).toBeCloseTo(slope(picked?.x ?? 0), 3);
  });

  test("高さが分からなければ、最初の平面の高さのまま", () => {
    expect(pickOnTerrain(downwardRay, 4, () => undefined)).toEqual({ x: 4, y: 2, planeHeight: 4 });
  });
});

function pointsFrom(coordinates: [number, number, number][]): Float32Array {
  return new Float32Array(coordinates.flat());
}

describe("地図の点群から地面の高さを決める", () => {
  test("近くの点の z の低い分位を返す（壁や木の高い点に引っぱられない）", () => {
    const ground = Array.from({ length: 90 }, (_unused, index): [number, number, number] => [0.001 * index, 0, 40 + 0.001 * (index % 10)]);
    const walls = Array.from({ length: 10 }, (_unused, index): [number, number, number] => [0, 0.01 * index, 45 + index]);

    const height = estimateGroundHeight(pointsFrom([...ground, ...walls]), 100, 0, 0);

    expect(height).toBeGreaterThanOrEqual(40);
    expect(height).toBeLessThan(40.01);
  });

  test("半径の外の点は使わない", () => {
    const near = Array.from({ length: 20 }, (): [number, number, number] => [0, 0, 5]);
    const far = Array.from({ length: 20 }, (): [number, number, number] => [30, 0, 99]);

    expect(estimateGroundHeight(pointsFrom([...near, ...far]), 40, 0, 0)).toBe(5);
  });

  test("近くの点が少ないと半径を広げ、それでも足りなければ undefined", () => {
    const sparse = Array.from({ length: groundHeightSearch.minimumPointCount }, (): [number, number, number] => [2, 0, 7]);

    expect(estimateGroundHeight(pointsFrom(sparse), sparse.length, 0, 0)).toBe(7);
    expect(estimateGroundHeight(pointsFrom(sparse.slice(0, 3)), 3, 0, 0)).toBeUndefined();
    expect(estimateGroundHeight(new Float32Array(), 0, 0, 0)).toBeUndefined();
  });

  test("非有限の z は数えない", () => {
    const points = Array.from({ length: 20 }, (_unused, index): [number, number, number] => [0, 0, index < 15 ? Number.NaN : 3]);

    expect(estimateGroundHeight(pointsFrom(points), 20, 0, 0)).toBeUndefined();
  });

  test("地図全体の高さの中央値（点が無ければ undefined）", () => {
    expect(estimateTypicalHeight(pointsFrom([[0, 0, 1], [0, 0, 3], [0, 0, 100]]), 3)).toBe(3);
    expect(estimateTypicalHeight(new Float32Array(), 0)).toBeUndefined();
  });
});
