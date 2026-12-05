import { describe, expect, it } from "vitest";
import { TrajectoryParseError, parseTrajectoryCsv } from "../src/decoding/trajectoryCsv.ts";

const header = "stamp_sec,x,y,z,roll,pitch,yaw,position_std_m";

describe("parseTrajectoryCsv", () => {
  it("lightnav の trajectory.csv のヘッダーの列名から x・y・z を取り出す", () => {
    const text = `${header}\n1.0,1,2,3,0,0,0,0.1\n2.0,4,5,6,0,0,0.5,0.2\n`;

    const result = parseTrajectoryCsv(text, 100);

    expect(result.count).toBe(2);
    expect([...result.positions]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.isDecimated).toBe(false);
  });

  it("列の順が違っても、列名で読む", () => {
    const result = parseTrajectoryCsv("z,y,x\n3,2,1\n6,5,4\n", 100);

    expect([...result.positions]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("CRLF・空行・数でない行・空欄の行は読み飛ばす", () => {
    const text = `${header}\r\n1,1,1,1,0,0,0,0\r\n\r\nx,y,z\r\n2,,2,2,0,0,0,0\r\n3,3,3,nan,0,0,0,0\r\n4,4,4,4,0,0,0,0\r\n`;

    const result = parseTrajectoryCsv(text, 100);

    expect(result.totalPoints).toBe(2);
    expect([...result.positions]).toEqual([1, 1, 1, 4, 4, 4]);
  });

  it("上限を超えたら等間隔に間引き、先頭と末尾は残す", () => {
    const rows = Array.from({ length: 11 }, (_, index) => `${String(index)},${String(index)},0,0,0,0,0,0`);

    const result = parseTrajectoryCsv([header, ...rows].join("\n"), 3);

    expect(result.count).toBe(3);
    expect(result.totalPoints).toBe(11);
    expect(result.isDecimated).toBe(true);
    expect([...result.positions].filter((_, index) => index % 3 === 0)).toEqual([0, 5, 10]);
  });

  it("行が無ければ点は 0 個", () => {
    expect(parseTrajectoryCsv(`${header}\n`, 100).count).toBe(0);
  });

  it("x・y・z の列が無ければ、理由つきで断る", () => {
    expect(() => parseTrajectoryCsv("stamp_sec,x,y\n1,2,3\n", 100)).toThrow(/z の列がありません/);
    expect(() => parseTrajectoryCsv("", 100)).toThrow(TrajectoryParseError);
  });

  it("点数の上限が不正なら断る", () => {
    expect(() => parseTrajectoryCsv(header, 1)).toThrow(/上限/);
  });
});
