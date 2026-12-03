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

describe("parseWaypointsYaml: lightnav（PyYAML、YAML 1.1）と値が違い得る数の書き方は断る", () => {
  const point = (fields: string) => `waypoints:\n- {${fields}}\n`;

  it("lightnav の yaml.safe_dump が書く数の形は読む", () => {
    const points = readPoints([
      "waypoints:",
      "- {x: 1.0e-07, y: -0.0, arrival_radius_m: 3, yaw: 1.0e+16, stamp: 1764000000.5, position_std_m: 0.04}",
      "- {x: +3, y: 0, arrival_action: 2, wait_s: 5.0}",
      "",
    ].join("\n"));

    expect(points).toEqual([
      { x: 1e-7, y: -0, arrival_radius_m: 3 },
      { x: 3, y: 0, arrival_radius_m: 0, arrival_action: 2, wait_s: 5 },
    ]);
  });

  it("0 で始まる整数（PyYAML は 8 進数として読む: 010 は 8）", () => {
    expect(readReason(point("x: 010, y: 1.0"))).toMatch(/waypoints\[0\]\.x は 10 進.*"010"/);
    expect(readReason(point("x: 1.0, y: -07"))).toMatch(/waypoints\[0\]\.y は 10 進/);
  });

  it("0o・0x・0b の整数、小数点の無い指数、符号の無い指数、符号つきの .5", () => {
    expect(readReason(point("x: 0o17, y: 1.0"))).toMatch(/waypoints\[0\]\.x は 10 進/);
    expect(readReason(point("x: 0x10, y: 1.0"))).toMatch(/waypoints\[0\]\.x は 10 進/);
    expect(readReason(point("x: 1e-7, y: 1.0"))).toMatch(/waypoints\[0\]\.x は/);
    expect(readReason(point("x: 1.0e7, y: 1.0"))).toMatch(/waypoints\[0\]\.x は 10 進/);
    expect(readReason(point("x: -.5, y: 1.0"))).toMatch(/waypoints\[0\]\.x は 10 進/);
  });

  it("到達半径・待つ秒数・向きにも同じ検査をかける", () => {
    expect(readReason(point("x: 1.0, y: 1.0, arrival_radius_m: 010"))).toMatch(/arrival_radius_m は 10 進/);
    expect(readReason(point("x: 1.0, y: 1.0, arrival_action: wait, wait_s: 010"))).toMatch(/wait_s は 10 進/);
    expect(readReason(point("x: 1.0, y: 1.0, arrival_action: stop, align_heading: true, heading_rad: 0x1"))).toMatch(/heading_rad は 10 進/);
  });

  it("arrival_action の数は整数の書き方だけ（2.0 は PyYAML では float なので lightnav が断る）", () => {
    expect(readReason(point("x: 1.0, y: 1.0, arrival_action: 2.0"))).toMatch(/arrival_action は/);
    expect(readReason(point("x: 1.0, y: 1.0, arrival_action: 02"))).toMatch(/arrival_action は/);
  });

  it("数の欄が別名（*a）なら断る（元の書き方を確かめられないため）", () => {
    expect(readReason("a: &a 1.0\nwaypoints:\n- {x: *a, y: 1.0}\n")).toMatch(/waypoints\[0\]\.x/);
  });

  it("重複したキー、複数の文書、解決できないタグは断る", () => {
    expect(readReason(point("x: 1.0, x: 2.0, y: 1.0"))).toMatch(/YAML として読めません/);
    expect(readReason("waypoints:\n- {x: 1.0, y: 1.0}\n---\nwaypoints: []\n")).toMatch(/YAML として読めません/);
    expect(readReason(point("x: !!float 1, y: 1.0"))).toMatch(/タグ|YAML/);
    expect(readReason(point("x: 1.0, y: 1.0, profile: !foo x"))).toMatch(/タグ|YAML/);
  });

  it("profile は、PyYAML が文字列以外として読む書き方を断る（引用符で囲めば読む）", () => {
    for (const value of ["yes", "off", "1_000", "1:30", "0b1", "2001-01-01", "-x"]) {
      expect(readReason(point(`x: 1.0, y: 1.0, arrival_action: manual, profile: ${value}`))).toMatch(/profile/);
    }
    expect(readPoints(point("x: 1.0, y: 1.0, arrival_action: manual, profile: 'yes'"))).toEqual([
      { x: 1, y: 1, arrival_radius_m: 0, arrival_action: 4, profile: "yes" },
    ]);
    expect(readPoints(point("x: 1.0, y: 1.0, arrival_action: manual, profile: narrow_2-a"))).toEqual([
      { x: 1, y: 1, arrival_radius_m: 0, arrival_action: 4, profile: "narrow_2-a" },
    ]);
  });
});

describe("parseWaypointsYaml: yaw・stamp・position_std_m は lightnav と同じく、null でなければ有限の数か調べる", () => {
  it("数でない・有限でない・10 進でない値は断る", () => {
    expect(readReason("waypoints:\n- {x: 1.0, y: 1.0, yaw: abc}\n")).toMatch(/waypoints\[0\]\.yaw は数値/);
    expect(readReason("waypoints:\n- {x: 1.0, y: 1.0, stamp: .nan}\n")).toMatch(/waypoints\[0\]\.stamp は有限/);
    expect(readReason("waypoints:\n- {x: 1.0, y: 1.0, position_std_m: true}\n")).toMatch(/waypoints\[0\]\.position_std_m は数値/);
    expect(readReason("waypoints:\n- {x: 1.0, y: 1.0, yaw: 010}\n")).toMatch(/waypoints\[0\]\.yaw は 10 進/);
  });

  it("null・~・空は読み飛ばす（値は一覧の点に入れない）", () => {
    expect(readPoints("waypoints:\n- {x: 1.0, y: 1.0, yaw: null, stamp: ~, position_std_m: }\n")).toEqual([
      { x: 1, y: 1, arrival_radius_m: 0 },
    ]);
  });
});

describe("parseWaypointsYaml: 別名が多すぎる文書", () => {
  it("例外を投げず、理由を返して断る", () => {
    const lines = ["a: &a [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]"];
    for (let level = 1; level <= 6; level += 1) lines.push(`l${level}: &l${level} [${Array(10).fill(level === 1 ? "*a" : `*l${level - 1}`).join(", ")}]`);
    lines.push("waypoints:\n- {x: 1.0, y: 1.0}\n");

    expect(readReason(lines.join("\n"))).toMatch(/YAML として読めません/);
  });
});

describe("parseWaypointsYaml: `<<` の併合は断る（yaml は併合せず黙って読み飛ばし、lightnav の PyYAML は併合するため）", () => {
  it("点の辞書で `<<` を使えば断る（lightnav では WAIT 5 秒、ビューアでは PASS になる）", () => {
    const base = "base: &b {arrival_action: 2, wait_s: 5.0}\n";
    expect(readReason(`${base}waypoints:\n- {x: 1.0, y: 1.0, <<: *b}\n`)).toMatch(/waypoints\[0\].*<</);
    expect(readReason(`${base}waypoints:\n- x: 1.0\n  y: 1.0\n  <<: [*b]\n`)).toMatch(/waypoints\[0\].*<</);
  });

  it("2 点目以降の `<<` も断る（到達半径を渡す形）", () => {
    const text = "r: &r {arrival_radius_m: 0.8}\nwaypoints:\n- {x: 1.0, y: 1.0}\n- {x: 2.0, y: 2.0, <<: *r}\n";
    expect(readReason(text)).toMatch(/waypoints\[1\].*<</);
  });

  it("最上位の `<<` も断る（frame_id: odom を渡す形）", () => {
    const text = "o: &o {frame_id: odom}\n<<: *o\nwaypoints:\n- {x: 1.0, y: 1.0}\n";
    expect(readReason(text)).toMatch(/トップレベル.*<</);
  });

  it("引用符つきの '<<' のキーも断る（読み方が違い得る形は受けない）", () => {
    expect(readReason("waypoints:\n- {x: 1.0, y: 1.0, '<<': {wait_s: 5.0}}\n")).toMatch(/waypoints\[0\].*<</);
  });

  it("点が別名（*p）で、その辞書に `<<` があっても断る", () => {
    const text = "b: &b {arrival_action: 2, wait_s: 5.0}\np: &p {x: 1.0, y: 1.0, <<: *b}\nwaypoints:\n- *p\n";
    expect(readReason(text)).toMatch(/waypoints\[0\].*<</);
  });

  it("%YAML 1.1 の指示子があっても、`<<` があれば断る", () => {
    const text = "%YAML 1.1\n---\nbase: &b {arrival_action: 2, wait_s: 5.0}\nwaypoints:\n- {x: 1.0, y: 1.0, <<: *b}\n";
    expect(parseWaypointsYaml(text).isValid).toBe(false);
  });
});
