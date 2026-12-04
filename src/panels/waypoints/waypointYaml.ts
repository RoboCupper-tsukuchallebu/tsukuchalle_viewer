// 一覧の点と、lightnav の send_waypoints が読む YAML の変換（lightnav_mission の waypoint_files.py の形）。
// 書く欄は frame_id: map と waypoints の x・y・arrival_radius_m、既定以外の到着時の行動の欄（arrival_action・wait_s・align_heading・heading_rad・profile）。
// YAML の最上位の欄の名前は `waypoints`（Issue #39 の本文の `points` は誤り）。
// 読むときは lightnav の parse_waypoints_document に合わせた検査（yaw・stamp・position_std_m は null でなければ有限の数か調べて、値は捨てる）。
// 知らない欄（recorded_with・correction_m・flagged など）は読み飛ばす。数・profile は、PyYAML（YAML 1.1）でも同じ値になる書き方だけを受ける。
import { isAlias, isMap, isScalar, parseDocument, type Document } from "yaml";
import type { Waypoint } from "../../control/missionClient.ts";
import { arrivalAction, behaviorOf, findWaypointProblem, isDefaultBehavior } from "../../control/waypointArrival.ts";
import { describeSource, isDecimalIntegerSource, isDecimalNumberSource, isStringInPyyaml } from "./pyyamlCompatibility.ts";

const frameId = "map";
/** µm の単位。PyYAML は `1e-7` のような小数点の無い指数表記を文字列として読むので、必ず小数点つきの固定の桁で書く。 */
const decimalPlaces = 6;
/** toFixed が指数表記を返さない範囲（1e21 未満）よりずっと小さく、地図の座標としては届かない大きさ。 */
const maximumMagnitude = 1e15;

function formatNumber(value: number, fieldName: string): string {
  if (!Number.isFinite(value) || Math.abs(value) >= maximumMagnitude) {
    throw new Error(`${fieldName} は有限で、絶対値が ${maximumMagnitude} 未満の数でなければ保存できません: ${value}`);
  }
  const text = value.toFixed(decimalPlaces);
  return text === `-${(0).toFixed(decimalPlaces)}` ? (0).toFixed(decimalPlaces) : text;
}

const arrivalActionNames = new Map<number, string>(Object.entries(arrivalAction).map(([name, value]) => [value, name]));

function behaviorLines(point: Waypoint, label: string): string[] {
  if (isDefaultBehavior(point)) return [];
  const behavior = behaviorOf(point);
  const lines: string[] = [];
  // JSON の文字列は YAML の二重引用符の文字列として読める。
  if (behavior.profile !== "") lines.push(`  profile: ${JSON.stringify(behavior.profile)}`);
  if (behavior.arrival_action !== arrivalAction.pass) lines.push(`  arrival_action: ${arrivalActionNames.get(behavior.arrival_action) ?? String(behavior.arrival_action)}`);
  if (behavior.wait_s !== 0) lines.push(`  wait_s: ${formatNumber(behavior.wait_s, `${label}の wait_s`)}`);
  if (behavior.align_heading) lines.push("  align_heading: true", `  heading_rad: ${formatNumber(behavior.heading_rad, `${label}の heading_rad`)}`);
  return lines;
}

/** 0 点や、lightnav が読み込みで止める値（有限でない、待ち秒の範囲外、通過と向き合わせなど）は、書かずに Error を投げる。 */
export function formatWaypointsYaml(points: readonly Waypoint[]): string {
  if (points.length === 0) throw new Error("waypoint が 1 点以上ないと保存できません");
  const lines = [`frame_id: ${frameId}`, "waypoints:"];
  points.forEach((point, index) => {
    const label = `${index + 1} 番目の点`;
    const problem = findWaypointProblem(point);
    if (problem) throw new Error(`${index + 1} 番目: ${problem}`);
    lines.push(
      `- x: ${formatNumber(point.x, `${label}の x`)}`,
      `  y: ${formatNumber(point.y, `${label}の y`)}`,
      `  arrival_radius_m: ${formatNumber(point.arrival_radius_m, `${label}の arrival_radius_m`)}`,
      ...behaviorLines(point, label),
    );
  });
  return `${lines.join("\n")}\n`;
}

export type WaypointsParseResult =
  | { isValid: true; points: readonly Waypoint[] }
  | { isValid: false; reason: string };

/** これより大きいファイルは読まない（service-manager の上限と同じ）。 */
const maximumTextCharacters = 1024 * 1024;
const unsupportedFrame = "map";

type Entry = Record<string, unknown>;
/** 欄の名前から、その欄の YAML の節（元の書き方を確かめるため）。 */
type NodeOf = (fieldName: string) => unknown;
/** lightnav が、null でなければ有限の数か調べる欄（値はビューアの点には持たせない）。 */
const checkedOnlyNumberFields = ["yaw", "stamp", "position_std_m"] as const;

function isEntry(value: unknown): value is Entry {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

class WaypointFileProblem extends Error {}

/** YAML 1.1 の併合のキー。yaml（1.2 の core）は併合せず、ただのキーとして読み飛ばすが、lightnav の PyYAML は併合する。 */
const mergeKey = "<<";

/** 辞書の節に `<<` のキーがあるか（引用符つき・別名のキーも含む。値が lightnav と違い得るので、併合するかどうかを問わず断る）。 */
function hasMergeKey(node: unknown, yamlDocument: Document): boolean {
  const resolvedNode = isAlias(node) ? node.resolve(yamlDocument) : node;
  if (!isMap(resolvedNode)) return false;
  return resolvedNode.items.some(({ key }) => {
    const resolvedKey = isAlias(key) ? key.resolve(yamlDocument) : key;
    return isScalar(resolvedKey) && resolvedKey.value === mergeKey;
  });
}

function rejectMergeKey(node: unknown, yamlDocument: Document, place: string): void {
  if (hasMergeKey(node, yamlDocument)) {
    throw new WaypointFileProblem(`${place}に ${mergeKey} の併合があるので読みません（lightnav の PyYAML は併合し、到着時の行動などが違い得るため。欄を直接書いてください）`);
  }
}

/** 理由の文に入れる値。文字列は引用符つき、undefined（欄が無い）は undefined と出す。 */
function describeValue(value: unknown): string {
  const text = JSON.stringify(value) as string | undefined;
  return text ?? String(value);
}

/** 型 → 有限 → 書き方の順に調べる（.nan・.inf は「有限」の理由にする）。 */
function readNumber(value: unknown, node: unknown, fieldName: string): number {
  if (typeof value !== "number") throw new WaypointFileProblem(`${fieldName} は数値でなければなりません: ${describeValue(value)}`);
  if (!Number.isFinite(value)) throw new WaypointFileProblem(`${fieldName} は有限でなければなりません: ${String(value)}`);
  if (!isDecimalNumberSource(node)) {
    throw new WaypointFileProblem(
      `${fieldName} は 10 進の数で書いてください（0 で始まる整数・0x・0o・小数点の無い指数などは、lightnav の PyYAML と値や扱いが違い得るため読みません）: ${describeSource(node)}`,
    );
  }
  return value;
}

function readArrivalAction(value: unknown, node: unknown, fieldName: string): number {
  if (typeof value === "string") {
    const known = (arrivalAction as Record<string, number>)[value.toLowerCase()];
    if (known !== undefined) return known;
  } else if (typeof value === "number" && Number.isInteger(value) && arrivalActionNames.has(value) && isDecimalIntegerSource(node)) {
    return value;
  }
  throw new WaypointFileProblem(`${fieldName} は ${[...arrivalActionNames.values()].join(" / ")} のどれか（または 0..4）でなければなりません: ${describeValue(value)}`);
}

/** 到着時の行動の欄。省略した欄と既定の値の欄は、点に持たせない（既定の動きは欄なしで表す）。 */
function readProfile(value: unknown, node: unknown, fieldName: string): string {
  if (typeof value !== "string") throw new WaypointFileProblem(`${fieldName} は文字列でなければなりません: ${describeValue(value)}`);
  if (!isStringInPyyaml(node)) {
    throw new WaypointFileProblem(`${fieldName} は引用符で囲んでください（lightnav の PyYAML は文字列以外として読み得る書き方です）: ${describeSource(node)}`);
  }
  return value;
}

function readBehavior(entry: Entry, nodeOf: NodeOf, prefix: string): Partial<Waypoint> {
  const behavior: Partial<Waypoint> = {};
  if ("arrival_action" in entry) {
    const action = readArrivalAction(entry["arrival_action"], nodeOf("arrival_action"), `${prefix}.arrival_action`);
    if (action !== arrivalAction.pass) behavior.arrival_action = action;
  }
  if ("profile" in entry) {
    const profile = readProfile(entry["profile"], nodeOf("profile"), `${prefix}.profile`);
    if (profile !== "") behavior.profile = profile;
  }
  if ("wait_s" in entry) {
    const waitSeconds = readNumber(entry["wait_s"], nodeOf("wait_s"), `${prefix}.wait_s`);
    if (waitSeconds !== 0) behavior.wait_s = waitSeconds;
  }
  if ("align_heading" in entry) {
    if (typeof entry["align_heading"] !== "boolean") throw new WaypointFileProblem(`${prefix}.align_heading は true / false でなければなりません: ${describeValue(entry["align_heading"])}`);
    if (entry["align_heading"]) behavior.align_heading = true;
  }
  if ("heading_rad" in entry) {
    const heading = readNumber(entry["heading_rad"], nodeOf("heading_rad"), `${prefix}.heading_rad`);
    if (behavior.align_heading === true) behavior.heading_rad = heading;
  }
  if (behavior.align_heading === true && !("heading_rad" in entry)) {
    throw new WaypointFileProblem(`${prefix}: align_heading が true のときは heading_rad が必要です`);
  }
  return behavior;
}

function readEntry(entry: unknown, yamlDocument: Document, index: number): Waypoint {
  const prefix = `waypoints[${String(index)}]`;
  if (!isEntry(entry)) throw new WaypointFileProblem(`${prefix} は辞書でなければなりません`);
  rejectMergeKey(yamlDocument.getIn(["waypoints", index], true), yamlDocument, `${prefix} `);
  const nodeOf: NodeOf = (fieldName) => yamlDocument.getIn(["waypoints", index, fieldName], true);
  const radius = "arrival_radius_m" in entry ? readNumber(entry["arrival_radius_m"], nodeOf("arrival_radius_m"), `${prefix}.arrival_radius_m`) : 0;
  if (radius < 0) throw new WaypointFileProblem(`${prefix}.arrival_radius_m は 0 以上でなければなりません`);
  for (const fieldName of checkedOnlyNumberFields) {
    const value = entry[fieldName];
    if (value !== null && value !== undefined) readNumber(value, nodeOf(fieldName), `${prefix}.${fieldName}`);
  }
  const point: Waypoint = {
    x: readNumber(entry["x"], nodeOf("x"), `${prefix}.x`),
    y: readNumber(entry["y"], nodeOf("y"), `${prefix}.y`),
    arrival_radius_m: radius,
    ...readBehavior(entry, nodeOf, prefix),
  };
  const problem = findWaypointProblem(point);
  if (problem) throw new WaypointFileProblem(`${prefix}: ${problem}`);
  return point;
}

function readDocument(document: unknown, yamlDocument: Document): readonly Waypoint[] {
  if (!isEntry(document)) throw new WaypointFileProblem("トップレベルは辞書でなければなりません");
  rejectMergeKey(yamlDocument.contents, yamlDocument, "トップレベル");
  const frame = "frame_id" in document ? document["frame_id"] : unsupportedFrame;
  if (frame !== unsupportedFrame) throw new WaypointFileProblem(`frame_id は ${unsupportedFrame} のみ対応: ${describeValue(frame)}`);
  const entries = document["waypoints"];
  if (!Array.isArray(entries) || entries.length === 0) {
    const hint = "points" in document ? "（points という欄は読みません。lightnav が読むのは waypoints です）" : "";
    throw new WaypointFileProblem(`waypoints は 1 点以上の配列でなければなりません${hint}`);
  }
  return entries.map((entry: unknown, index) => readEntry(entry, yamlDocument, index));
}

function firstLine(message: string): string {
  return message.split("\n")[0] ?? "";
}

/**
 * lightnav の waypoint の YAML を、一覧の点にする（lightnav の parse_waypoints_document に合わせた検査。数と profile は PyYAML でも同じ値になる書き方だけ受けるので、lightnav より厳しい形がある）。
 * 断るときは、画面に出す理由を返す。MANUAL・profile・align_heading の点は、lightnav も読み込めるので読む（profile は送るときに断る）。
 */
export function parseWaypointsYaml(text: string): WaypointsParseResult {
  if (text.length > maximumTextCharacters) {
    return { isValid: false, reason: `ファイルが大きすぎます（${String(maximumTextCharacters)} 文字まで）` };
  }
  const yamlDocument = parseDocument(text);
  const [firstError] = yamlDocument.errors;
  if (firstError) return { isValid: false, reason: `YAML として読めません: ${firstLine(firstError.message)}` };
  // 警告の多くは解決できないタグ（!!float 1・!foo など）。yaml は文字列にするが、PyYAML は値にするか止まるので読まない。
  const [firstWarning] = yamlDocument.warnings;
  if (firstWarning) return { isValid: false, reason: `YAML の警告があるので読みません（タグなどの読み方が lightnav と違い得るため）: ${firstLine(firstWarning.message)}` };
  let document: unknown;
  try {
    document = yamlDocument.toJS();
  } catch (error) {
    // 別名の数が多すぎる文書など。
    return { isValid: false, reason: `YAML として読めません: ${firstLine(error instanceof Error ? error.message : String(error))}` };
  }
  try {
    return { isValid: true, points: readDocument(document, yamlDocument) };
  } catch (error) {
    if (error instanceof WaypointFileProblem) return { isValid: false, reason: error.message };
    throw error;
  }
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** ロボット側の gamepad_<UTC の日付>_<時刻>.yaml と同じ並びの名前（UTC）。 */
export function waypointFileName(moment: Date): string {
  const date = `${moment.getUTCFullYear()}${twoDigits(moment.getUTCMonth() + 1)}${twoDigits(moment.getUTCDate())}`;
  const time = `${twoDigits(moment.getUTCHours())}${twoDigits(moment.getUTCMinutes())}${twoDigits(moment.getUTCSeconds())}`;
  return `waypoints_${date}_${time}.yaml`;
}
