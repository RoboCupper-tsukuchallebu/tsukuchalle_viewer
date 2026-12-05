import { describe, expect, it } from "vitest";
import { PcdParseError, parsePcd } from "../src/decoding/pcdParser.ts";

const binaryHeader = (points: number, extra = "") =>
  `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${String(points)}\nHEIGHT 1\n${extra}POINTS ${String(points)}\nDATA binary\n`;

function binaryPcd(points: readonly (readonly number[])[], header = binaryHeader(points.length), floatsPerPoint = 3): ArrayBuffer {
  const headerBytes = new TextEncoder().encode(header);
  const buffer = new ArrayBuffer(headerBytes.length + points.length * floatsPerPoint * 4);
  new Uint8Array(buffer).set(headerBytes);
  const view = new DataView(buffer, headerBytes.length);
  points.forEach((point, pointIndex) => {
    point.forEach((value, valueIndex) => { view.setFloat32((pointIndex * floatsPerPoint + valueIndex) * 4, value, true); });
  });
  return buffer;
}

const asciiPcd = (lines: string[], header = "# .PCD v0.7\nVERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 3\nHEIGHT 1\nPOINTS 3\nDATA ascii\n") =>
  new TextEncoder().encode(header + lines.join("\n") + "\n").buffer;

describe("parsePcd（binary）", () => {
  it("lightnav の map.pcd の形（FIELDS x y z、float32、binary）から点を読み、高さで色を付ける", () => {
    const result = parsePcd(binaryPcd([[1, 2, 0], [3, 4, 5], [-1, -2, 10]]), 100);

    expect(result.count).toBe(3);
    expect(result.totalPoints).toBe(3);
    expect(result.isDecimated).toBe(false);
    expect([...result.points]).toEqual([1, 2, 0, 3, 4, 5, -1, -2, 10]);
    expect([result.minimumZ, result.maximumZ]).toEqual([0, 10]);
    expect([...result.colors.slice(0, 3)]).toEqual([0, 0, 1]); // 一番低い点は青
    expect([...result.colors.slice(6, 9)]).toEqual([1, 0, 0]); // 一番高い点は赤
  });

  it("x・y・z 以外の欄（intensity など）があっても、1 点の大きさを数えて x・y・z を読む", () => {
    const header = "VERSION 0.7\nFIELDS intensity x y z\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH 2\nHEIGHT 1\nPOINTS 2\nDATA binary\n";

    const result = parsePcd(binaryPcd([[99, 1, 2, 3], [98, 4, 5, 6]], header, 4), 100);

    expect([...result.points]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("COUNT が 2 以上の欄の後ろにある x・y・z も、正しい位置から読む", () => {
    const header = "VERSION 0.7\nFIELDS rgbpair x y z\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 2 1 1 1\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA binary\n";

    const result = parsePcd(binaryPcd([[7, 7, 1, 2, 3]], header, 5), 100);

    expect([...result.points]).toEqual([1, 2, 3]);
  });

  it("有限でない点（NaN・無限大）は読み飛ばす", () => {
    const result = parsePcd(binaryPcd([[1, 1, 1], [Number.NaN, 0, 0], [2, 2, Number.POSITIVE_INFINITY], [3, 3, 3]]), 100);

    expect(result.totalPoints).toBe(2);
    expect([...result.points]).toEqual([1, 1, 1, 3, 3, 3]);
  });

  it("上限を超えたら等間隔に間引き、間引いたと分かる", () => {
    const points = Array.from({ length: 10 }, (_, index) => [index, 0, 0]);

    const result = parsePcd(binaryPcd(points), 4);

    expect(result.count).toBe(4);
    expect(result.totalPoints).toBe(10);
    expect(result.isDecimated).toBe(true);
    expect([...result.points].filter((_, index) => index % 3 === 0)).toEqual([0, 2, 5, 7]);
  });

  it("上限ちょうどなら間引かない", () => {
    const result = parsePcd(binaryPcd([[0, 0, 0], [1, 0, 0]]), 2);

    expect(result.isDecimated).toBe(false);
    expect(result.count).toBe(2);
  });

  it("点が 0 個でも例外にしない", () => {
    const result = parsePcd(binaryPcd([]), 10);

    expect(result.count).toBe(0);
    expect(result.totalPoints).toBe(0);
  });

  it("データが宣言より短い（途中までのファイル）なら、理由つきで断る", () => {
    const buffer = binaryPcd([[1, 1, 1], [2, 2, 2]], binaryHeader(5));

    expect(() => parsePcd(buffer, 100)).toThrow(/データが足りません/);
  });

  it("宣言が桁違いに大きくても、配列を作る前にデータ不足で断る", () => {
    const buffer = binaryPcd([[1, 1, 1]], binaryHeader(4_000_000_000));

    expect(() => parsePcd(buffer, 100)).toThrow(PcdParseError);
  });
});

describe("parsePcd（ascii）", () => {
  it("ascii の点を読む", () => {
    const result = parsePcd(asciiPcd(["1 2 3", "4.5 5.5 6.5", "-1e1 0 0"]), 100);

    expect(result.count).toBe(3);
    expect([...result.points]).toEqual([1, 2, 3, 4.5, 5.5, 6.5, -10, 0, 0]);
  });

  it("nan の行と空行は読み飛ばし、x・y・z の列は FIELDS の順で決める", () => {
    const header = "VERSION 0.7\nFIELDS intensity z y x\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH 2\nHEIGHT 1\nPOINTS 2\nDATA ascii\n";

    const result = parsePcd(asciiPcd(["9 3 2 1", "", "9 nan 0 0"], header), 100);

    expect([...result.points]).toEqual([1, 2, 3]);
    expect(result.totalPoints).toBe(1);
  });

  it("ascii も上限を超えたら間引く", () => {
    const lines = Array.from({ length: 6 }, (_, index) => `${String(index)} 0 0`);
    const header = "VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH 6\nHEIGHT 1\nPOINTS 6\nDATA ascii\n";

    const result = parsePcd(asciiPcd(lines, header), 3);

    expect(result.count).toBe(3);
    expect(result.isDecimated).toBe(true);
  });

  it("宣言より行が少なくても、読めた点だけで表示する", () => {
    const result = parsePcd(asciiPcd(["1 2 3"]), 100);

    expect(result.count).toBe(1);
  });
});

describe("parsePcd の断り方", () => {
  const header = (data: string, fields = "x y z", sizes = "4 4 4", types = "F F F") => `VERSION 0.7\nFIELDS ${fields}\nSIZE ${sizes}\nTYPE ${types}\nWIDTH 1\nHEIGHT 1\nPOINTS 1\nDATA ${data}\n`;
  const toBuffer = (text: string) => new TextEncoder().encode(text + "1 2 3\n").buffer;

  it("binary_compressed は、未対応と理由を出して断る", () => {
    expect(() => parsePcd(toBuffer(header("binary_compressed")), 100)).toThrow(/binary_compressed.*未対応/);
  });

  it("知らない DATA の形式は断る", () => {
    expect(() => parsePcd(toBuffer(header("hex")), 100)).toThrow(/DATA hex は未対応/);
  });

  it("x・y・z が無い、または float32 でないものは断る", () => {
    expect(() => parsePcd(toBuffer(header("ascii", "x y", "4 4", "F F")), 100)).toThrow(/z の欄がありません/);
    expect(() => parsePcd(toBuffer(header("ascii", "x y z", "8 8 8", "F F F")), 100)).toThrow(/float32/);
    expect(() => parsePcd(toBuffer(header("ascii", "x y z", "4 4 4", "I I I")), 100)).toThrow(/float32/);
  });

  it("ヘッダーが壊れている・DATA の行が無いものは断る", () => {
    expect(() => parsePcd(new TextEncoder().encode("VERSION 0.7\nFIELDS x y z\n").buffer, 100)).toThrow(/ヘッダー/);
    expect(() => parsePcd(new TextEncoder().encode("").buffer, 100)).toThrow(PcdParseError);
    expect(() => parsePcd(toBuffer("VERSION 0.7\nFIELDS x y z\nDATA ascii\n"), 100)).toThrow(/FIELDS・SIZE・TYPE/);
    expect(() => parsePcd(toBuffer(header("ascii", "x y z", "4 4", "F F F")), 100)).toThrow(/個数が合いません/);
  });

  it("点の数の宣言が不正なら断る", () => {
    const broken = "VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nWIDTH abc\nHEIGHT 1\nDATA ascii\n1 2 3\n";

    expect(() => parsePcd(new TextEncoder().encode(broken).buffer, 100)).toThrow(/点の数/);
  });

  it("点数の上限が不正なら断る", () => {
    expect(() => parsePcd(binaryPcd([[1, 1, 1]]), 0)).toThrow(/上限/);
  });
});
