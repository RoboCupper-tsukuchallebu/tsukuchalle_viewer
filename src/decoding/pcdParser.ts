// PCD ファイル（lightnav の data/map/map.pcd など）を読む（Issue #53）。ascii と binary に対応し、x・y・z（float32）だけを取り出す。
// 点が上限を超えるときは、有限な点を等間隔に間引く（PointCloud2 の extractPointCloud と同じ選び方）。
import { writeHeightColor } from "../panels/3d/colors.ts";
import type { ExtractedPointCloud } from "./pointCloud.ts";

export type ParsedPcd = ExtractedPointCloud & {
  /** ファイルにあった有限な点の数（間引く前）。 */
  totalPoints: number;
  /** 上限を超えて間引いたか。 */
  isDecimated: boolean;
};

/** 読めない理由を画面に出すための例外。message はそのまま画面に出せる。 */
export class PcdParseError extends Error {}

/** ヘッダーの大きさの上限。lightnav の map.pcd は 200 バイトほど。 */
const maximumHeaderBytes = 16 * 1024;
const float32Bytes = 4;
const newline = 0x0a;

type PcdHeader = {
  fields: string[];
  sizes: number[];
  types: string[];
  counts: number[];
  declaredPoints: number;
  dataFormat: string;
  dataOffset: number;
};

function readHeaderLines(bytes: Uint8Array): { lines: string[]; dataFormat: string; dataOffset: number } {
  const decoder = new TextDecoder("utf-8");
  const lines: string[] = [];
  let offset = 0;
  while (offset < bytes.length && offset < maximumHeaderBytes) {
    const end = bytes.indexOf(newline, offset);
    if (end < 0) break;
    const line = decoder.decode(bytes.subarray(offset, end)).trim();
    offset = end + 1;
    if (line.startsWith("DATA")) {
      const dataFormat = line.split(/\s+/)[1];
      if (dataFormat === undefined) throw new PcdParseError("PCD の DATA の行に形式がありません");
      return { lines, dataFormat, dataOffset: offset };
    }
    lines.push(line);
  }
  throw new PcdParseError("PCD のヘッダー（DATA の行まで）を読めません");
}

function numbersOf(tokens: string[], name: string): number[] {
  const numbers = tokens.map(Number);
  if (numbers.some((value) => !Number.isInteger(value) || value < 0)) throw new PcdParseError(`PCD の ${name} の値が不正です`);
  return numbers;
}

function parseHeader(bytes: Uint8Array): PcdHeader {
  const { lines, dataFormat, dataOffset } = readHeaderLines(bytes);
  const entries = new Map<string, string[]>();
  for (const line of lines) {
    if (line === "" || line.startsWith("#")) continue;
    const [key, ...values] = line.split(/\s+/);
    if (key !== undefined) entries.set(key.toUpperCase(), values);
  }
  const fields = entries.get("FIELDS");
  const types = entries.get("TYPE");
  const sizeTokens = entries.get("SIZE");
  if (!fields || !types || !sizeTokens) throw new PcdParseError("PCD のヘッダーに FIELDS・SIZE・TYPE のどれかがありません");
  const sizes = numbersOf(sizeTokens, "SIZE");
  const counts = entries.has("COUNT") ? numbersOf(entries.get("COUNT") ?? [], "COUNT") : fields.map(() => 1);
  if (sizes.length !== fields.length || types.length !== fields.length || counts.length !== fields.length) {
    throw new PcdParseError("PCD の FIELDS・SIZE・TYPE・COUNT の個数が合いません");
  }
  const declared = entries.get("POINTS")?.[0];
  const width = entries.get("WIDTH")?.[0];
  const height = entries.get("HEIGHT")?.[0] ?? "1";
  const declaredPoints = declared !== undefined ? Number(declared) : Number(width) * Number(height);
  if (!Number.isSafeInteger(declaredPoints) || declaredPoints < 0) throw new PcdParseError("PCD の点の数（POINTS または WIDTH × HEIGHT）が不正です");
  return { fields, sizes, types, counts, declaredPoints, dataFormat, dataOffset };
}

/** x・y・z それぞれの、1 点の中の位置（binary はバイト、ascii は列）。float32 でなければ理由つきで断る。 */
function coordinateLocations(header: PcdHeader, unit: "bytes" | "columns"): [number, number, number] {
  const locations = ["x", "y", "z"].map((name) => {
    const index = header.fields.indexOf(name);
    if (index < 0) throw new PcdParseError(`PCD に ${name} の欄がありません`);
    if (header.types[index] !== "F" || header.sizes[index] !== float32Bytes || (header.counts[index] ?? 0) < 1) {
      throw new PcdParseError(`PCD の ${name} は float32（TYPE F、SIZE 4）である必要があります`);
    }
    let location = 0;
    for (let previous = 0; previous < index; previous++) {
      const count = header.counts[previous] ?? 1;
      location += unit === "bytes" ? (header.sizes[previous] ?? 0) * count : count;
    }
    return location;
  });
  return [locations[0] ?? 0, locations[1] ?? 0, locations[2] ?? 0];
}

/** 有限な点だけを x, y, z の順に並べて返す（間引く前）。 */
function readBinaryPoints(bytes: Uint8Array, header: PcdHeader): { points: Float32Array; count: number } {
  const stride = header.sizes.reduce((sum, size, index) => sum + size * (header.counts[index] ?? 1), 0);
  if (stride < 1) throw new PcdParseError("PCD の 1 点の大きさが 0 です");
  const available = Math.floor((bytes.length - header.dataOffset) / stride);
  if (available < header.declaredPoints) {
    throw new PcdParseError(`PCD のデータが足りません（宣言 ${String(header.declaredPoints)} 点、読める点 ${String(available)}）。ファイルが途中までかもしれません`);
  }
  const [xOffset, yOffset, zOffset] = coordinateLocations(header, "bytes");
  const view = new DataView(bytes.buffer, bytes.byteOffset + header.dataOffset, bytes.length - header.dataOffset);
  const points = new Float32Array(header.declaredPoints * 3);
  let count = 0;
  for (let index = 0; index < header.declaredPoints; index++) {
    const start = index * stride;
    const x = view.getFloat32(start + xOffset, true);
    const y = view.getFloat32(start + yOffset, true);
    const z = view.getFloat32(start + zOffset, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    points[count * 3] = x;
    points[count * 3 + 1] = y;
    points[count * 3 + 2] = z;
    count++;
  }
  return { points, count };
}

function readAsciiPoints(bytes: Uint8Array, header: PcdHeader): { points: Float32Array; count: number } {
  const [xColumn, yColumn, zColumn] = coordinateLocations(header, "columns");
  const text = new TextDecoder("utf-8").decode(bytes.subarray(header.dataOffset));
  // 1 行は少なくとも 2 文字（数字と改行）なので、宣言が大きすぎても配列はデータの大きさまでしか取らない。
  const capacity = Math.min(header.declaredPoints, Math.floor(text.length / 2) + 1);
  const points = new Float32Array(capacity * 3);
  let count = 0;
  let lineStart = 0;
  while (lineStart < text.length && count < header.declaredPoints) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd < 0) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd).trim();
    lineStart = lineEnd + 1;
    if (line === "") continue;
    const columns = line.split(/\s+/);
    const x = Number(columns[xColumn]);
    const y = Number(columns[yColumn]);
    const z = Number(columns[zColumn]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    points[count * 3] = x;
    points[count * 3 + 1] = y;
    points[count * 3 + 2] = z;
    count++;
  }
  return { points, count };
}

/** PCD の中身（ArrayBuffer）から、最大 maximumPoints 点を取り出し、高さで色を付ける。 */
export function parsePcd(buffer: ArrayBuffer, maximumPoints: number): ParsedPcd {
  if (!Number.isSafeInteger(maximumPoints) || maximumPoints < 1) throw new PcdParseError("点数の上限が不正です");
  const bytes = new Uint8Array(buffer);
  const header = parseHeader(bytes);
  if (header.dataFormat === "binary_compressed") {
    throw new PcdParseError("map.pcd は binary_compressed（LZF 圧縮）で、ビューアは未対応です（解凍の処理が無いため）。ascii か binary で保存してください");
  }
  if (header.dataFormat !== "binary" && header.dataFormat !== "ascii") throw new PcdParseError(`PCD の DATA ${header.dataFormat} は未対応です`);
  const finite = header.dataFormat === "binary" ? readBinaryPoints(bytes, header) : readAsciiPoints(bytes, header);
  const count = Math.min(finite.count, maximumPoints);
  const points = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let minimumZ = Infinity;
  let maximumZ = -Infinity;
  for (let index = 0; index < count; index++) {
    const source = Math.floor((index * finite.count) / count) * 3;
    const destination = index * 3;
    const z = finite.points[source + 2] ?? 0;
    points[destination] = finite.points[source] ?? 0;
    points[destination + 1] = finite.points[source + 1] ?? 0;
    points[destination + 2] = z;
    minimumZ = Math.min(minimumZ, z);
    maximumZ = Math.max(maximumZ, z);
  }
  for (let index = 0; index < count; index++) {
    const offset = index * 3;
    writeHeightColor(colors, offset, points[offset + 2] ?? 0, minimumZ, maximumZ);
  }
  return { points, colors, count, minimumZ, maximumZ, totalPoints: finite.count, isDecimated: finite.count > count };
}
