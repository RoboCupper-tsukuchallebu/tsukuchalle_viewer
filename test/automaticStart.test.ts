import { describe, expect, it } from "vitest";
import type { RobotPoseInMap } from "../src/panels/3d/robotPose.ts";
import { chooseAutomaticStart } from "../src/panels/waypoints/automaticStart.ts";

const poseAt = (x: number, y: number): RobotPoseInMap => ({ isAvailable: true, x, y, z: 0, yawRadians: 0 });
/** x 軸の上に 0, 2, 4, 6 m と並ぶ 4 点。 */
const straightRoute = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }, { x: 6, y: 0 }];

describe("chooseAutomaticStart（通過した点を自動で飛ばす。Issue #45 の決定 4）", () => {
  it("ロボットの位置が分からなければ 1 番目から走り、その理由を出す", () => {
    const start = chooseAutomaticStart(straightRoute, { isAvailable: false, reason: "TF が古くなっています" });

    expect(start.startIndex).toBe(0);
    expect(start.isPoseKnown).toBe(false);
    expect(start.reason).toBe("ロボットの位置が分からないため、1 番目から走ります（TF が古くなっています）");
  });

  it("点が無ければ 0", () => {
    expect(chooseAutomaticStart([], poseAt(0, 0)).startIndex).toBe(0);
  });

  it("最も近い点がまだ前方（次の点へ向かう向きに通り過ぎていない）なら、その点から", () => {
    const start = chooseAutomaticStart(straightRoute, poseAt(1.8, 0.5));

    expect(start.startIndex).toBe(1);
    expect(start.isPoseKnown).toBe(true);
    expect(start.reason).toBe("ロボットに最も近い点は 2 番目（0.54 m）で、まだ通り過ぎていないため、その点から走ります");
  });

  it("最も近い点をもう通り過ぎている（入ってくる区間にも出ていく区間にも射影すると正）なら、次の点から", () => {
    const start = chooseAutomaticStart(straightRoute, poseAt(2.3, -0.4));

    expect(start.startIndex).toBe(2);
    expect(start.reason).toBe("ロボットに最も近い点は 2 番目（0.50 m）で、もう通り過ぎているため、3 番目から走ります");
  });

  it("最も近い点の真横（射影が 0）は、まだ通り過ぎていないとみなす", () => {
    expect(chooseAutomaticStart(straightRoute, poseAt(2, 0.3)).startIndex).toBe(1);
  });

  it("最初の点の手前にいれば 1 番目から", () => {
    expect(chooseAutomaticStart(straightRoute, poseAt(-1, 0)).startIndex).toBe(0);
  });

  it("最も近い点が最後の点なら、通り過ぎていてもその点から（それより後ろの点は無い）", () => {
    const start = chooseAutomaticStart(straightRoute, poseAt(7, 0));

    expect(start.startIndex).toBe(3);
    expect(start.reason).toBe("ロボットに最も近い点は最後の 4 番目（1.00 m）のため、その点から走ります");
  });

  it("次の点と同じ位置（長さ 0 の区間）なら、通り過ぎたか決められないので、その点から", () => {
    const duplicated = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 0 }, { x: 4, y: 0 }];

    expect(chooseAutomaticStart(duplicated, poseAt(2.2, 0)).startIndex).toBe(1);
  });

  it("同じ距離の点が複数あれば、番号の小さい点を最も近い点とする", () => {
    const route = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 0 }, { x: -2, y: 0 }];

    expect(chooseAutomaticStart(route, poseAt(0, 1)).startIndex).toBe(0);
  });

  it("始点と終点が同じ周回のルートでは、出発前でも最後の点が最も近くなり、最後の点から走りうる。ほぼ同じ距離の 1 番目を注意に出す", () => {
    const loop = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 0.1 }];

    // 最後の点（0, 0.1）のほうが近いので、最後の点から走る。仕様どおり。確認画面で見て、必要なら手で選び直す。
    const start = chooseAutomaticStart(loop, poseAt(0, 0.2));

    expect(start.startIndex).toBe(3);
    expect(start.similarlyNearPointNumbers).toEqual([1]);
  });

  describe("曲がり角・折り返し（出ていく区間だけでなく、入ってくる区間でも通り過ぎたかを見る）", () => {
    it("折り返しの手前（入ってくる区間の上で角に近づいている途中）なら、角の点を飛ばさない", () => {
      const reversal = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }];

      const start = chooseAutomaticStart(reversal, poseAt(6, 0));

      expect(start.startIndex).toBe(1);
      expect(start.reason).toBe("ロボットに最も近い点は 2 番目（4.00 m）で、まだ通り過ぎていないため、その点から走ります");
    });

    it("直角の角の 2 m 手前なら、角の点を飛ばさない（角を斜めに切らない）", () => {
      const rightAngle = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

      expect(chooseAutomaticStart(rightAngle, poseAt(8, 0.3)).startIndex).toBe(1);
    });

    it("直角の角を曲がり終えて出ていく区間に入っていれば、次の点から", () => {
      const rightAngle = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

      expect(chooseAutomaticStart(rightAngle, poseAt(10.2, 1)).startIndex).toBe(2);
    });

    it("折り返しを過ぎて戻り始めていても、入ってくる区間の向きにまだ角より手前なら、角の点から（安全側。通り過ぎたと決められない）", () => {
      const reversal = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }];

      expect(chooseAutomaticStart(reversal, poseAt(9, 0.2)).startIndex).toBe(1);
    });

    it.each([
      ["区間の真上", 10, 4],
      ["内側 0.1 m", 9.9, 4],
      ["外側 0.1 m", 10.1, 4],
    ])("直角の角を曲がり終えて出ていく区間の前半にいれば、どちら側でも次の点から（%s）", (_label, robotX, robotY) => {
      const rightAngle = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

      expect(chooseAutomaticStart(rightAngle, poseAt(robotX, robotY)).startIndex).toBe(2);
    });

    it("120° 曲がる角を曲がり終えて 3 m 先（出ていく区間の真上）にいれば、次の点から", () => {
      const corner = { x: 10, y: 0 };
      const outgoingDirection = { x: Math.cos((2 * Math.PI) / 3), y: Math.sin((2 * Math.PI) / 3) };
      const sharpTurn = [{ x: 0, y: 0 }, corner, { x: corner.x + 10 * outgoingDirection.x, y: corner.y + 10 * outgoingDirection.y }];

      const start = chooseAutomaticStart(sharpTurn, poseAt(corner.x + 3 * outgoingDirection.x, corner.y + 3 * outgoingDirection.y));

      expect(start.startIndex).toBe(2);
    });

    it("折り返しの手前で、帰りの区間の側へずれて近づいている（帰りの区間のほうが近い）ときも、折り返しの点を飛ばさない", () => {
      const reversal = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }];

      expect(chooseAutomaticStart(reversal, poseAt(6, 0.5)).startIndex).toBe(1);
    });

    it("直角を曲がった直後（角から 1 m 以内）は、内側なら角の点から、外側なら次の点から（残る問題。差は 1 m 以内）", () => {
      const rightAngle = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

      expect(chooseAutomaticStart(rightAngle, poseAt(9.9, 0.8)).startIndex).toBe(1);
      expect(chooseAutomaticStart(rightAngle, poseAt(10.1, 0.8)).startIndex).toBe(2);
    });

    it("鈍角に曲がる角でも、手前にいれば角の点から、角の先にいれば次の点から", () => {
      const obtuse = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 5 }];

      expect(chooseAutomaticStart(obtuse, poseAt(9, 0.5)).startIndex).toBe(1);
      expect(chooseAutomaticStart(obtuse, poseAt(11, 0.4)).startIndex).toBe(2);
    });
  });

  describe("同じ場所を 2 度通るルート（ほぼ同じ距離の別の点を注意に出す）", () => {
    const outAndBack = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 0 }];

    it("往復の復路にいても、番号の小さい往路の点を選ぶ。同じ距離の復路の点を注意に出す", () => {
      const start = chooseAutomaticStart(outAndBack, poseAt(4, 0));

      // 最も近い点だけで決めるので往路の 2 番目から走る（仕様の範囲。注意で人に確かめてもらう）。
      expect(start.startIndex).toBe(1);
      expect(start.similarlyNearPointNumbers).toEqual([4]);
    });

    it("隣どうしの点は、ほぼ同じ距離でも注意に出さない（ふつうの一本道）", () => {
      expect(chooseAutomaticStart(straightRoute, poseAt(3, 0)).similarlyNearPointNumbers).toEqual([]);
    });

    it.each([
      ["0.5 m 間隔で点の上", 0.5, 1.0],
      ["0.5 m 間隔で点の間", 0.5, 1.25],
      ["1 m 間隔で点の上", 1, 2],
      ["1 m 間隔で点の間", 1, 1.5],
    ])("点の間隔が狭い一本道でも注意に出さない（%s）", (_label, spacingMeters, robotX) => {
      const denseRoute = Array.from({ length: 9 }, (_unused, index) => ({ x: index * spacingMeters, y: 0 }));

      expect(chooseAutomaticStart(denseRoute, poseAt(robotX, 0.1)).similarlyNearPointNumbers).toEqual([]);
    });

    it("8 の字で 2 周目の交差点付近にいれば、1 周目の交差点の点を注意に出す", () => {
      const figureEight = [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }, { x: 5, y: -5 }, { x: 0, y: 0 }, { x: -5, y: 5 }, { x: -10, y: 0 }, { x: -5, y: -5 }, { x: 0, y: 0.1 }];

      expect(chooseAutomaticStart(figureEight, poseAt(0, 0.3)).similarlyNearPointNumbers).toEqual([1, 5]);
    });

    it("距離の差が 1 m を超える点は注意に出さない", () => {
      const route = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 2.5, y: 0 }];

      expect(chooseAutomaticStart(route, poseAt(0, 0)).similarlyNearPointNumbers).toEqual([]);
    });

    it("距離の差がちょうど 1 m の点は注意に出す", () => {
      const route = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 2, y: 0 }];

      expect(chooseAutomaticStart(route, poseAt(0.5, 0)).similarlyNearPointNumbers).toEqual([4]);
    });

    it("ロボットの位置が分からなければ注意に出す点は無い", () => {
      expect(chooseAutomaticStart(outAndBack, { isAvailable: false, reason: "TF がありません" }).similarlyNearPointNumbers).toEqual([]);
    });
  });
});
