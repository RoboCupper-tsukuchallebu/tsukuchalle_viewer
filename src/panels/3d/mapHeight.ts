/** 地図の点群（xyz を並べた Float32Array）から、(x, y) の近くの地面の高さを求める。 */
export const groundHeightSearch = {
  /** 近くの点を探す水平の半径（m）。 */
  radiusMeters: 1,
  /** 点が足りないときに広げる半径（m）。 */
  widenedRadiusMeters: 3,
  /** これより点が少なければ「近くに点が無い」とする。 */
  minimumPointCount: 10,
  /** 低い方からこの割合の点を地面とみなす（最小値は外れ値に、平均は壁や木に引っぱられる）。 */
  groundQuantile: 0.1,
} as const;
const typicalHeightSampleLimit = 20_000;
const valuesPerPoint = 3;

function quantile(sortedValues: number[], fraction: number): number {
  const index = Math.min(sortedValues.length - 1, Math.floor(sortedValues.length * fraction));
  return sortedValues[index] ?? Number.NaN;
}

function collectHeightsNear(positions: Float32Array, pointCount: number, x: number, y: number, radius: number): number[] {
  const radiusSquared = radius * radius;
  const heights: number[] = [];
  for (let index = 0; index < pointCount; index += 1) {
    const offset = index * valuesPerPoint;
    const deltaX = (positions[offset] ?? Number.NaN) - x;
    const deltaY = (positions[offset + 1] ?? Number.NaN) - y;
    if (deltaX * deltaX + deltaY * deltaY <= radiusSquared) heights.push(positions[offset + 2] ?? Number.NaN);
  }
  return heights.filter(Number.isFinite);
}

/** (x, y) の近くの点の z の低い分位。近くに点が無ければ undefined。 */
export function estimateGroundHeight(positions: Float32Array, pointCount: number, x: number, y: number): number | undefined {
  for (const radius of [groundHeightSearch.radiusMeters, groundHeightSearch.widenedRadiusMeters]) {
    const heights = collectHeightsNear(positions, pointCount, x, y, radius);
    if (heights.length >= groundHeightSearch.minimumPointCount) {
      return quantile(heights.sort((first, second) => first - second), groundHeightSearch.groundQuantile);
    }
  }
  return undefined;
}

/** 地図全体の z の中央値（等間隔に間引いた点から）。クリックの光線を当てる最初の平面の高さに使う。点が無ければ undefined。 */
export function estimateTypicalHeight(positions: Float32Array, pointCount: number): number | undefined {
  const step = Math.max(1, Math.floor(pointCount / typicalHeightSampleLimit));
  const heights: number[] = [];
  for (let index = 0; index < pointCount; index += step) {
    const height = positions[index * valuesPerPoint + 2];
    if (height !== undefined && Number.isFinite(height)) heights.push(height);
  }
  if (heights.length === 0) return undefined;
  return quantile(heights.sort((first, second) => first - second), 0.5);
}
