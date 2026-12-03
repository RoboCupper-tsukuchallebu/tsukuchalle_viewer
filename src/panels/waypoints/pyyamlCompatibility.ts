// lightnav は PyYAML（YAML 1.1）で読み、ビューアは yaml（YAML 1.2 の core）で読む。
// 同じ文字が両方で同じ値になる書き方だけを受けるための、元の文字列の検査（Issue #39、PR #40 のレビュー）。
// parse の version: "1.1" に替えると、キーの y が true になり、すべてのファイルが壊れるので使わない。
import { isScalar, Scalar } from "yaml";

/**
 * 両方で同じ値になる 10 進の数の形。
 * - 0 で始まる整数（010）は PyYAML では 8 進数（8）なので受けない。0x・0o・0b・`_`・`:` も受けない。
 * - 指数は、小数点があり、指数に符号があるときだけ（PyYAML は 1e-7 も 1.0e7 も文字列として読む）。
 * - 小数点のあとの数字は 1 桁以上（`.5`・`1.` のような書き方は受けない。safe_dump は書かない）。
 */
const decimalNumberSource = /^[-+]?(?:0|[1-9][0-9]*)(?:\.[0-9]+(?:[eE][-+][0-9]+)?)?$/;
/** 両方で同じ整数になる形（arrival_action の数）。2.0 は PyYAML では float なので lightnav が断る。 */
const decimalIntegerSource = /^[-+]?(?:0|[1-9][0-9]*)$/;
/** 引用符の無い文字列のうち、PyYAML でも文字列になる形（英字か _ で始まり、英数字・_・- だけ）。 */
const plainStringSource = /^[A-Za-z_][A-Za-z0-9_-]*$/;
/** 英字で始まっても、PyYAML が真偽か null として読む語。 */
const pyyamlBooleanOrNullWords = new Set([
  "yes", "Yes", "YES", "no", "No", "NO", "true", "True", "TRUE", "false", "False", "FALSE",
  "on", "On", "ON", "off", "Off", "OFF", "null", "Null", "NULL",
]);

/** 引用符の無い、別名でない scalar の元の文字列。別名などで確かめられなければ undefined。 */
function plainSourceOf(node: unknown): string | undefined {
  if (!isScalar(node) || node.type !== Scalar.PLAIN) return undefined;
  const source: unknown = (node as { source?: unknown }).source;
  return typeof source === "string" ? source : undefined;
}

/** 数の欄が、PyYAML でも同じ値になる 10 進の書き方か。 */
export function isDecimalNumberSource(node: unknown): boolean {
  const source = plainSourceOf(node);
  return source !== undefined && decimalNumberSource.test(source);
}

/** 整数の欄が、PyYAML でも同じ整数になる書き方か。 */
export function isDecimalIntegerSource(node: unknown): boolean {
  const source = plainSourceOf(node);
  return source !== undefined && decimalIntegerSource.test(source);
}

/** 文字列の欄が、PyYAML でも文字列になる書き方か（引用符つき・ブロックは常に文字列）。 */
export function isStringInPyyaml(node: unknown): boolean {
  if (!isScalar(node)) return false;
  if (node.type !== Scalar.PLAIN) return true;
  const source = plainSourceOf(node);
  return source !== undefined && plainStringSource.test(source) && !pyyamlBooleanOrNullWords.has(source);
}

/** 理由の文に入れる元の書き方。 */
export function describeSource(node: unknown): string {
  const source = plainSourceOf(node);
  return source === undefined ? "（別名など、元の書き方を確かめられない形）" : JSON.stringify(source);
}
