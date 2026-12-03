import { describe, expect, it } from "vitest";
import { formatWaypointsYaml, parseWaypointsYaml } from "../../src/panels/waypoints/waypointYaml.ts";

function readPoints(text: string) {
  const result = parseWaypointsYaml(text);
  if (!result.isValid) throw new Error(`読めるはずの YAML が断られた: ${result.reason}`);
  return result.points;
}

function readReason(text: string): string {
  const result = parseWaypointsYaml(text);
  if (result.isValid) throw new Error("断られるはずの YAML が読めた");
  return result.reason;
}

describe("parseWaypointsYaml: 読める形", () => {
  it("send_waypoints / gamepad_waypoints と同じ形（frame_id と waypoints の x・y・arrival_radius_m）", () => {
    const points = readPoints("frame_id: map\nrecorded_with: gamepad\nwaypoints:\n- x: 1.5\n  y: -2.0\n  arrival_radius_m: 0.8\n- x: 3\n  y: 4\n");

    expect(points).toEqual([{ x: 1.5, y: -2, arrival_radius_m: 0.8 }, { x: 3, y: 4, arrival_radius_m: 0 }]);
  });

  it("frame_id が無ければ map として読む（lightnav と同じ）", () => {
    expect(readPoints("waypoints:\n- {x: 1, y: 2}\n")).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }]);
  });

  it("知らない欄（付加欄・将来の欄）は読み飛ばす", () => {
    const points = readPoints([
      "frame_id: map", "recorded_with: online", "future_top_level: [1, 2]", "waypoints:",
      "- x: 1", "  y: 2", "  yaw: 0.3", "  stamp: 1764000000.5", "  position_std_m: 0.04", "  correction_m: 0.2", "  flagged: large_correction",
      "  something_new: {a: 1}", "",
    ].join("\n"));

    expect(points).toEqual([{ x: 1, y: 2, arrival_radius_m: 0 }]);
  });

  it("到着時の行動の欄を読む（名前は大文字小文字を問わず、0..4 の整数でもよい）", () => {
    const points = readPoints([
      "waypoints:",
      "- {x: 1, y: 1, arrival_action: wait, wait_s: 5.5}",
      "- {x: 2, y: 2, arrival_action: STOP}",
      "- {x: 3, y: 3, arrival_action: 3}",
      "- {x: 4, y: 4, arrival_action: pass}",
      "- {x: 5, y: 5, arrival_action: stop, align_heading: true, heading_rad: 1.5}",
      "- {x: 6, y: 6, arrival_action: manual, profile: narrow}",
      "",
    ].join("\n"));

    expect(points).toEqual([
      { x: 1, y: 1, arrival_radius_m: 0, arrival_action: 2, wait_s: 5.5 },
      { x: 2, y: 2, arrival_radius_m: 0, arrival_action: 1 },
      { x: 3, y: 3, arrival_radius_m: 0, arrival_action: 3 },
      { x: 4, y: 4, arrival_radius_m: 0 },
      { x: 5, y: 5, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 1.5 },
      { x: 6, y: 6, arrival_radius_m: 0, arrival_action: 4, profile: "narrow" },
    ]);
  });

  it("保存した YAML を読み直すと、同じ一覧に戻る（行動の欄を保つ）", () => {
    const original = [
      { x: 1.5, y: -2, arrival_radius_m: 0.8, arrival_action: 2, wait_s: 5 },
      { x: 0.25, y: 3, arrival_radius_m: 0 },
      { x: 9, y: 9, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 1.5 },
      { x: 1, y: 1, arrival_radius_m: 0, arrival_action: 3 },
    ];

    expect(readPoints(formatWaypointsYaml(original))).toEqual(original);
  });
});

describe("parseWaypointsYaml: 断る形（取り込まず、理由を出す）", () => {
  it("YAML として読めない", () => {
    expect(readReason("waypoints: [\n- x: : :")).toMatch(/YAML として読めません/);
    expect(readReason("")).toMatch(/辞書/);
  });

  it("トップレベルが辞書でない、waypoints が無い・空・配列でない", () => {
    expect(readReason("- 1\n- 2\n")).toMatch(/トップレベルは辞書/);
    expect(readReason("frame_id: map\n")).toMatch(/waypoints は 1 点以上/);
    expect(readReason("waypoints: []\n")).toMatch(/waypoints は 1 点以上/);
    expect(readReason("waypoints: 3\n")).toMatch(/waypoints は 1 点以上/);
  });

  it("lightnav が points ではなく waypoints を読むので、points: だけのファイルには、その旨を添える", () => {
    expect(readReason("frame_id: map\npoints:\n- {x: 1, y: 2}\n")).toMatch(/points.*waypoints/);
  });

  it("frame_id が map でない", () => {
    expect(readReason("frame_id: odom\nwaypoints:\n- {x: 1, y: 2}\n")).toMatch(/frame_id は map のみ対応: "odom"/);
  });

  it("点が辞書でない、x・y が数値でない（文字列・真偽・無い・nan・inf）", () => {
    expect(readReason("waypoints:\n- 5\n")).toMatch(/waypoints\[0\] は辞書/);
    expect(readReason("waypoints:\n- {x: abc, y: 2}\n")).toMatch(/waypoints\[0\]\.x は数値/);
    expect(readReason("waypoints:\n- {x: 1, y: '2'}\n")).toMatch(/waypoints\[0\]\.y は数値/);
    expect(readReason("waypoints:\n- {x: true, y: 2}\n")).toMatch(/waypoints\[0\]\.x は数値/);
    expect(readReason("waypoints:\n- {x: 1}\n")).toMatch(/waypoints\[0\]\.y は数値/);
    expect(readReason("waypoints:\n- {x: 1, y: 2}\n- {x: .nan, y: 2}\n")).toMatch(/waypoints\[1\]\.x は有限/);
    expect(readReason("waypoints:\n- {x: .inf, y: 2}\n")).toMatch(/waypoints\[0\]\.x は有限/);
  });

  it("到達半径が負または数値でない", () => {
    expect(readReason("waypoints:\n- {x: 1, y: 2, arrival_radius_m: -0.1}\n")).toMatch(/arrival_radius_m は 0 以上/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, arrival_radius_m: wide}\n")).toMatch(/arrival_radius_m は数値/);
  });

  it("到着時の行動の欄が契約に合わない（lightnav が読み込み時に止める形）", () => {
    expect(readReason("waypoints:\n- {x: 1, y: 2, arrival_action: jump}\n")).toMatch(/arrival_action は/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, arrival_action: 9}\n")).toMatch(/arrival_action は/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, arrival_action: wait, wait_s: 601}\n")).toMatch(/waypoints\[0\]: wait_s は 0 以上 600/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, wait_s: -1}\n")).toMatch(/wait_s/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, align_heading: yes_please}\n")).toMatch(/align_heading は true \/ false/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, arrival_action: stop, align_heading: true}\n")).toMatch(/heading_rad が必要/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, align_heading: true, heading_rad: 1}\n")).toMatch(/両立しません/);
    expect(readReason("waypoints:\n- {x: 1, y: 2, profile: 5}\n")).toMatch(/profile は文字列/);
  });

  it("大きすぎるファイルは読まない", () => {
    expect(readReason(`# ${"x".repeat(1024 * 1024)}\nwaypoints:\n- {x: 1, y: 2}\n`)).toMatch(/大きすぎ/);
  });
});
