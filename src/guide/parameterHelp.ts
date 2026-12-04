import { inlineToPlainText, type InlineNode, type MarkdownBlock } from "./markdown.ts";

/**
 * 説明の文書（lightnav の docs/guide/lightnav-guide.md）のパラメータ表の 1 行。
 * 表は、見出し「### <ノード名>」の下に置き、行は「| `パラメータ名` | 既定値 | X13 の値 | 意味 | 走行中に変更 |」の形。
 * 各欄は、文書に書いてあるまま（`コード`・**太字** は飾りとして出す）。
 */
export type ParameterHelp = {
  readonly defaultValue: readonly InlineNode[];
  readonly x13Value: readonly InlineNode[];
  readonly meaning: readonly InlineNode[];
  readonly changeableWhileRunning: readonly InlineNode[];
};

/** ノード名 → パラメータ名 → 説明。 */
export type ParameterHelpIndex = ReadonlyMap<string, ReadonlyMap<string, ParameterHelp>>;

/** 表の 1 行に要る欄の数（パラメータ名・既定値・X13 の値・意味・走行中に変更）。 */
const requiredCellCount = 5;
const nodeHeadingLevel = 3;
const nodeNamePattern = /^[A-Za-z0-9_]+/;

/** パラメータ名の欄は、コードだけ（`名前`）のときに限る。見出しの行や区切りの行を、行として読まないため。 */
function parameterNameOf(cell: readonly InlineNode[] | undefined): string | undefined {
  const [onlyNode] = cell ?? [];
  return cell?.length === 1 && onlyNode?.kind === "code" ? onlyNode.text.trim() : undefined;
}

/**
 * 文書のブロックから、パラメータ表の行を集める。ノードは、直前の「###」の見出しの先頭の英数字と下線の名前。
 * 「#」「##」の見出しが来たら、ノードは無くなる（その下の表は集めない）。同じ名前が 2 つあれば、先のものを使う。
 */
export function buildParameterHelpIndex(blocks: readonly MarkdownBlock[]): ParameterHelpIndex {
  const index = new Map<string, Map<string, ParameterHelp>>();
  let currentNode: string | undefined;
  for (const block of blocks) {
    if (block.kind === "heading" && block.level < nodeHeadingLevel) {
      currentNode = undefined;
    } else if (block.kind === "heading" && block.level === nodeHeadingLevel) {
      currentNode = nodeNamePattern.exec(inlineToPlainText(block.content).trim())?.[0];
    } else if (block.kind === "table" && currentNode !== undefined) {
      const rowsOfNode = index.get(currentNode) ?? new Map<string, ParameterHelp>();
      for (const row of block.rows) {
        const name = parameterNameOf(row[0]);
        if (name === undefined || row.length < requiredCellCount || rowsOfNode.has(name)) {
          continue;
        }
        rowsOfNode.set(name, {
          defaultValue: row[1] ?? [],
          x13Value: row[2] ?? [],
          meaning: row[3] ?? [],
          changeableWhileRunning: row[4] ?? [],
        });
      }
      index.set(currentNode, rowsOfNode);
    }
  }
  return index;
}

/** 該当の行。無ければ undefined（呼ぶ側が「説明がありません」と出す）。 */
export function findParameterHelp(index: ParameterHelpIndex, nodeName: string, parameterName: string): ParameterHelp | undefined {
  return index.get(nodeName)?.get(parameterName);
}
