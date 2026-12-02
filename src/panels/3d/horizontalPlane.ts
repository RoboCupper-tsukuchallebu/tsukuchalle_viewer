import type { Vector } from "./transformTree.ts";

export type PlanePoint = { x: number; y: number };
const parallelTolerance = 1e-10;
const heightRefinementCount = 6;

/** 光線を水平な平面 z = planeHeight に交差させる。平行・後方なら undefined。 */
export function intersectHorizontalPlane(ray: { origin: Vector; direction: Vector }, planeHeight: number): PlanePoint | undefined {
  if (Math.abs(ray.direction.z) < parallelTolerance) return undefined;
  const distance = (planeHeight - ray.origin.z) / ray.direction.z;
  if (distance < 0) return undefined;
  return { x: ray.origin.x + ray.direction.x * distance, y: ray.origin.y + ray.direction.y * distance };
}

/**
 * 地図の高さが場所で変わるので、平面の高さを (x, y) の地面の高さに合わせながら交差を繰り返す。
 * heightAt が値を返さなければ、そのときの平面の高さのままにする。
 */
export function pickOnTerrain(
  ray: { origin: Vector; direction: Vector },
  startHeight: number,
  heightAt: (x: number, y: number) => number | undefined,
): { x: number; y: number; planeHeight: number } | undefined {
  let planeHeight = startHeight;
  let point = intersectHorizontalPlane(ray, planeHeight);
  for (let attempt = 0; point && attempt < heightRefinementCount; attempt += 1) {
    const height = heightAt(point.x, point.y);
    if (height === undefined) break;
    planeHeight = height;
    point = intersectHorizontalPlane(ray, planeHeight);
  }
  return point ? { ...point, planeHeight } : undefined;
}
