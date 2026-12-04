// ロボット PC の説明の文書（Markdown）を読む小さな変換。依存は足さない。
// 対応する書き方は、見出し・段落・箇条書き（番号つきを含む）・表・コード（囲みと行の中）・太字・区切り線・リンク（文字だけ出す）。
// それ以外の書き方（斜体・引用・入れ子の箇条書き・画像・HTML）は、書いたままの文字で出る。
// ここは文字を木の形にするだけで、画面には触らない。画面に出すのは markdownDom.ts（textContent だけで組む）。

export type InlineNode =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "bold"; readonly children: readonly InlineNode[] };

export type TableCells = readonly (readonly InlineNode[])[];

export type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: number; readonly content: readonly InlineNode[] }
  | { readonly kind: "paragraph"; readonly content: readonly InlineNode[] }
  | { readonly kind: "list"; readonly isOrdered: boolean; readonly items: readonly (readonly InlineNode[])[] }
  | { readonly kind: "table"; readonly header: TableCells; readonly rows: readonly TableCells[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "rule" };

const headingPattern = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const bulletPattern = /^[ \t]{0,3}[-*+][ \t]+(.*)$/;
const orderedPattern = /^[ \t]{0,3}\d{1,9}[.)][ \t]+(.*)$/;
const fencePattern = /^[ \t]{0,3}(`{3,}|~{3,})/;
const rulePattern = /^[ \t]{0,3}([-*_])([ \t]*\1){2,}[ \t]*$/;
const tableSeparatorPattern = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const inlinePattern = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\([^)\s]*\)/;
const continuationPattern = /^[ \t]{2,}\S/;

/** 行の中の `コード`・**太字**・[文字](リンク) を読む。リンクは文字だけにする（アドレスは使わない）。 */
export function parseInline(source: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let rest = source;
  while (rest !== "") {
    const match = inlinePattern.exec(rest);
    if (match === null) {
      nodes.push({ kind: "text", text: rest });
      break;
    }
    if (match.index > 0) {
      nodes.push({ kind: "text", text: rest.slice(0, match.index) });
    }
    if (match[1] !== undefined) {
      nodes.push({ kind: "code", text: match[1] });
    } else if (match[2] !== undefined) {
      nodes.push({ kind: "bold", children: parseInline(match[2]) });
    } else {
      nodes.push({ kind: "text", text: match[3] ?? "" });
    }
    rest = rest.slice(match.index + match[0].length);
  }
  return nodes;
}

/** 表の 1 行を、セルの文字に分ける。`\|` はセルの中の縦線。`コード` の中の縦線は区切りにしない。 */
export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  const cells: string[] = [];
  let current = "";
  let isInCode = false;
  for (let position = 0; position < trimmed.length; position += 1) {
    const character = trimmed.charAt(position);
    if (character === "\\" && trimmed.charAt(position + 1) === "|") {
      current += "|";
      position += 1;
    } else if (character === "`") {
      isInCode = !isInCode;
      current += character;
    } else if (character === "|" && !isInCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  // 最後の縦線のあとが空なら、セルとして数えない。
  if (current.trim() !== "" || !trimmed.endsWith("|")) {
    cells.push(current.trim());
  }
  return cells;
}

const isTableLine = (line: string | undefined): line is string => line !== undefined && line.trim().startsWith("|");

function startsTable(line: string, nextLine: string | undefined): boolean {
  return isTableLine(line) && nextLine !== undefined && tableSeparatorPattern.test(nextLine);
}

function endsParagraph(line: string, nextLine: string | undefined): boolean {
  return (
    line.trim() === "" ||
    headingPattern.test(line) ||
    bulletPattern.test(line) ||
    orderedPattern.test(line) ||
    fencePattern.test(line) ||
    rulePattern.test(line) ||
    startsTable(line, nextLine)
  );
}

type Parsed<Block extends MarkdownBlock> = { readonly block: Block; readonly nextIndex: number };

function parseFencedCode(lines: readonly string[], startIndex: number, marker: string): Parsed<MarkdownBlock> {
  const codeLines: string[] = [];
  let index = startIndex + 1;
  while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
    codeLines.push(lines[index] ?? "");
    index += 1;
  }
  // 閉じる囲みを読み飛ばす（無ければ最後まで）。
  return { block: { kind: "code", text: codeLines.join("\n") }, nextIndex: index + 1 };
}

function parseTable(lines: readonly string[], startIndex: number): Parsed<MarkdownBlock> {
  const header = splitTableRow(lines[startIndex] ?? "").map(parseInline);
  const rows: TableCells[] = [];
  let index = startIndex + 2;
  while (isTableLine(lines[index])) {
    rows.push(splitTableRow(lines[index] ?? "").map(parseInline));
    index += 1;
  }
  return { block: { kind: "table", header, rows }, nextIndex: index };
}

function parseList(lines: readonly string[], startIndex: number, itemPattern: RegExp): Parsed<MarkdownBlock> {
  const items: InlineNode[][] = [];
  let index = startIndex;
  while (index < lines.length) {
    const itemMatch = itemPattern.exec(lines[index] ?? "");
    if (itemMatch === null) {
      break;
    }
    let itemText = itemMatch[1] ?? "";
    index += 1;
    // 字下げした続きの行は、同じ項目の続き。
    while (index < lines.length && continuationPattern.test(lines[index] ?? "") && !itemPattern.test(lines[index] ?? "")) {
      itemText += ` ${(lines[index] ?? "").trim()}`;
      index += 1;
    }
    items.push(parseInline(itemText));
  }
  return { block: { kind: "list", isOrdered: itemPattern === orderedPattern, items }, nextIndex: index };
}

function parseParagraph(lines: readonly string[], startIndex: number): Parsed<MarkdownBlock> {
  const paragraphLines = [(lines[startIndex] ?? "").trim()];
  let index = startIndex + 1;
  while (index < lines.length && !endsParagraph(lines[index] ?? "", lines[index + 1])) {
    paragraphLines.push((lines[index] ?? "").trim());
    index += 1;
  }
  return { block: { kind: "paragraph", content: parseInline(paragraphLines.join(" ")) }, nextIndex: index };
}

/** Markdown の文字を、ブロックの並びにする。壊れた書き方でも、読めるところまで読んで、投げない。 */
export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    const fence = fencePattern.exec(line);
    const heading = headingPattern.exec(line);
    let parsed: Parsed<MarkdownBlock>;
    if (fence !== null) {
      parsed = parseFencedCode(lines, index, fence[1] ?? "```");
    } else if (heading !== null) {
      parsed = { block: { kind: "heading", level: (heading[1] ?? "#").length, content: parseInline(heading[2] ?? "") }, nextIndex: index + 1 };
    } else if (rulePattern.test(line)) {
      parsed = { block: { kind: "rule" }, nextIndex: index + 1 };
    } else if (startsTable(line, lines[index + 1])) {
      parsed = parseTable(lines, index);
    } else if (bulletPattern.test(line)) {
      parsed = parseList(lines, index, bulletPattern);
    } else if (orderedPattern.test(line)) {
      parsed = parseList(lines, index, orderedPattern);
    } else {
      parsed = parseParagraph(lines, index);
    }
    blocks.push(parsed.block);
    index = parsed.nextIndex;
  }
  return blocks;
}

/** ノードの文字だけを、飾りなしでつなぐ。 */
export function inlineToPlainText(nodes: readonly InlineNode[]): string {
  return nodes.map((node) => (node.kind === "bold" ? inlineToPlainText(node.children) : node.text)).join("");
}
