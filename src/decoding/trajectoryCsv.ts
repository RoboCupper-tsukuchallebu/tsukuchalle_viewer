// lightnav の trajectory.csv（ヘッダー `stamp_sec,x,y,z,roll,pitch,yaw,position_std_m`）を読み、x・y・z の並びにする（Issue #53）。

export type ParsedTrajectory = {
  /** x, y, z の順に並べた map 座標。 */
  positions: Float32Array;
  count: number;
  /** 読めた行の数（間引く前）。 */
  totalPoints: number;
  isDecimated: boolean;
};

/** 読めない理由を画面に出すための例外。message はそのまま画面に出せる。 */
export class TrajectoryParseError extends Error {}

function columnIndex(header: string[], name: string): number {
  const index = header.indexOf(name);
  if (index < 0) throw new TrajectoryParseError(`trajectory.csv のヘッダーに ${name} の列がありません`);
  return index;
}

/** 空欄と欠けた列は NaN（Number("") は 0 になるので、先に弾く）。 */
function numberOf(column: string | undefined): number {
  return column === undefined || column.trim() === "" ? Number.NaN : Number(column);
}

/** CSV の本文から、有限な x・y・z の行だけを取り、最大 maximumPoints 点に等間隔に間引く（先頭と末尾は残す）。 */
export function parseTrajectoryCsv(text: string, maximumPoints: number): ParsedTrajectory {
  if (!Number.isSafeInteger(maximumPoints) || maximumPoints < 2) throw new TrajectoryParseError("点数の上限が不正です");
  const lines = text.split(/\r?\n/);
  const header = (lines[0] ?? "").split(",").map((name) => name.trim());
  const [xColumn, yColumn, zColumn] = [columnIndex(header, "x"), columnIndex(header, "y"), columnIndex(header, "z")];
  const rows: number[] = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === "") continue;
    const columns = line.split(",");
    const x = numberOf(columns[xColumn]);
    const y = numberOf(columns[yColumn]);
    const z = numberOf(columns[zColumn]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    rows.push(x, y, z);
  }
  const totalPoints = rows.length / 3;
  const count = Math.min(totalPoints, maximumPoints);
  const positions = new Float32Array(count * 3);
  for (let index = 0; index < count; index++) {
    const source = (count === 1 ? 0 : Math.round((index * (totalPoints - 1)) / (count - 1))) * 3;
    positions.set(rows.slice(source, source + 3), index * 3);
  }
  return { positions, count, totalPoints, isDecimated: totalPoints > count };
}
