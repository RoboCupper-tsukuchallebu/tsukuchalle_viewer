import { describe, expect, it } from "vitest";
import { evaluateGamepadImport, type GamepadImportEvaluation } from "../src/panels/waypoints/gamepadImport.ts";

const header = (frameId: string) => ({ stamp: { sec: 0, nanosec: 0 }, frame_id: frameId });
function pathOf(frameId: string, positions: readonly (readonly [number, number, number])[]) {
  return {
    header: header(frameId),
    poses: positions.map(([x, y, z]) => ({ header: header(frameId), pose: { position: { x, y, z }, orientation: { x: 0, y: 0, z: 0, w: 1 } } })),
  };
}

function expectBlocked(evaluation: GamepadImportEvaluation, reasonPart: string): void {
  expect(evaluation.isReady).toBe(false);
  if (!evaluation.isReady) expect(evaluation.reason).toContain(reasonPart);
}

describe("evaluateGamepadImport", () => {
  it("まだ受け取っていなければ、取り込めず理由を返す", () => {
    expectBlocked(evaluateGamepadImport(undefined), "まだ受け取っていません");
  });

  it("形式を読めなければ、取り込めず理由を返す", () => {
    expectBlocked(evaluateGamepadImport({ poses: "x" }), "形式を読めません");
  });

  it("0 点なら、取り込めず理由を返す", () => {
    expectBlocked(evaluateGamepadImport(pathOf("map", [])), "0 個");
  });

  it("frame が map でなければ、取り込めず frame の名前を理由に出す", () => {
    expectBlocked(evaluateGamepadImport(pathOf("odom", [[1, 2, 0]])), "odom");
  });

  it("map の Path は、順番どおり・到達半径 0 の点にする（z は捨てる）", () => {
    const result = evaluateGamepadImport(pathOf("map", [[1, 2, 3], [4, 5, 6]]));
    expect(result).toEqual({ isReady: true, points: [{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 4, y: 5, arrival_radius_m: 0 }] });
  });
});
