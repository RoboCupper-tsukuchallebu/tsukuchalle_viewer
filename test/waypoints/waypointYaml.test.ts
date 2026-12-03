import { describe, expect, it } from "vitest";
import { formatWaypointsYaml, waypointFileName } from "../../src/panels/waypoints/waypointYaml.ts";

describe("formatWaypointsYaml", () => {
  it("send_waypoints と同じ形（frame_id: map と waypoints の x・y・arrival_radius_m）で書く", () => {
    // Act
    const text = formatWaypointsYaml([{ x: 1.5, y: -2, arrival_radius_m: 0 }, { x: 0.25, y: 3, arrival_radius_m: 0.8 }]);

    // Assert
    expect(text).toBe([
      "frame_id: map",
      "waypoints:",
      "- x: 1.500000",
      "  y: -2.000000",
      "  arrival_radius_m: 0.000000",
      "- x: 0.250000",
      "  y: 3.000000",
      "  arrival_radius_m: 0.800000",
      "",
    ].join("\n"));
  });

  it("どの数も小数点つきの固定の桁で書く（1e-7 のような指数表記は PyYAML が文字列として読み、lightnav に断られる）", () => {
    const text = formatWaypointsYaml([{ x: 1e-7, y: -1e-9, arrival_radius_m: 100000 }]);

    expect(text).not.toMatch(/e[-+]?\d/i);
    expect(text).toContain("x: 0.000000\n");
    expect(text).toContain("y: 0.000000\n");
    expect(text).toContain("arrival_radius_m: 100000.000000\n");
  });

  it("有限でない値は書かずに断る（nan や inf を YAML に残さない）", () => {
    expect(() => formatWaypointsYaml([{ x: Number.NaN, y: 0, arrival_radius_m: 0 }])).toThrow(/有限/);
    expect(() => formatWaypointsYaml([{ x: 0, y: Number.POSITIVE_INFINITY, arrival_radius_m: 0 }])).toThrow(/有限/);
  });

  it("既定の動き（通過・待たない・向きなし）の点には、行動の欄を書かない。既定以外は lightnav の書き方（名前・wait_s・align_heading と heading_rad）で書く", () => {
    const text = formatWaypointsYaml([
      { x: 1, y: 2, arrival_radius_m: 0, arrival_action: 0, wait_s: 0, align_heading: false, heading_rad: 0.7, profile: "" },
      { x: 3, y: 4, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 },
      { x: 5, y: 6, arrival_radius_m: 0, arrival_action: 3 },
      { x: 7, y: 8, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 1.5 },
    ]);

    expect(text).toBe([
      "frame_id: map",
      "waypoints:",
      "- x: 1.000000", "  y: 2.000000", "  arrival_radius_m: 0.000000",
      "- x: 3.000000", "  y: 4.000000", "  arrival_radius_m: 0.000000", "  arrival_action: wait", "  wait_s: 5.000000",
      "- x: 5.000000", "  y: 6.000000", "  arrival_radius_m: 0.000000", "  arrival_action: pause",
      "- x: 7.000000", "  y: 8.000000", "  arrival_radius_m: 0.000000", "  arrival_action: stop", "  align_heading: true", "  heading_rad: 1.500000",
      "",
    ].join("\n"));
  });

  it("lightnav が読み込みで止める点（待ち秒の範囲外など）は、書かずに何番目かを添えて断る", () => {
    expect(() => formatWaypointsYaml([{ x: 0, y: 0, arrival_radius_m: 0 }, { x: 0, y: 0, arrival_radius_m: 0, arrival_action: 2, wait_s: 601 }])).toThrow(/2 番目: wait_s/);
  });

  it("0 点は書かずに断る（send_waypoints が 0 点のファイルを拒むため）", () => {
    expect(() => formatWaypointsYaml([])).toThrow(/1 点以上/);
  });
});

describe("waypointFileName", () => {
  it("UTC の日時から waypoints_<日付>_<時刻>.yaml を作る（ロボット側の gamepad_<日付>_<時刻>.yaml と並べやすい形）", () => {
    expect(waypointFileName(new Date(Date.UTC(2026, 11, 3, 6, 5, 9)))).toBe("waypoints_20261203_060509.yaml");
  });
});
