import { describe, expect, test } from "vitest";
import { inlineToPlainText, parseInline, parseMarkdown, splitTableRow } from "../src/guide/markdown.ts";

describe("parseInline", () => {
  test("コードと太字を取り出し、あいだの文字はそのまま残す", () => {
    // Arrange・Act
    const nodes = parseInline("先頭 `v_max` と **強い** 末尾");

    // Assert
    expect(nodes).toEqual([
      { kind: "text", text: "先頭 " },
      { kind: "code", text: "v_max" },
      { kind: "text", text: " と " },
      { kind: "bold", children: [{ kind: "text", text: "強い" }] },
      { kind: "text", text: " 末尾" },
    ]);
  });

  test("太字の中のコードも読む", () => {
    expect(parseInline("**`v_max` を上げる**")).toEqual([{ kind: "bold", children: [{ kind: "code", text: "v_max" }, { kind: "text", text: " を上げる" }] }]);
  });

  test("リンクは文字だけにして、アドレスは残さない", () => {
    expect(parseInline("[説明](https://example.test/a)を見る")).toEqual([{ kind: "text", text: "説明" }, { kind: "text", text: "を見る" }]);
  });

  test("閉じていない記号と、アンダースコアの名前は、書いたままの文字にする", () => {
    expect(parseInline("**閉じない と v_max_x")).toEqual([{ kind: "text", text: "**閉じない と v_max_x" }]);
  });

  test("HTML は要素にせず、書いたままの文字にする", () => {
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([{ kind: "text", text: "<img src=x onerror=alert(1)>" }]);
  });
});

describe("splitTableRow", () => {
  test("前後の縦線とセルの空白を取る", () => {
    expect(splitTableRow("| a | b |  c |")).toEqual(["a", "b", "c"]);
  });

  test("空のセルは数え、最後の縦線のあとの空は数えない", () => {
    expect(splitTableRow("| a |  | c |")).toEqual(["a", "", "c"]);
  });

  test("縦線を `コード` の中に書いても、`\\|` で書いても、区切りにしない", () => {
    expect(splitTableRow("| `a|b` | x \\| y |")).toEqual(["`a|b`", "x | y"]);
  });

  test("前後の縦線が無い書き方も読む", () => {
    expect(splitTableRow("a | b")).toEqual(["a", "b"]);
  });
});

describe("parseMarkdown", () => {
  test("見出しの段を数え、行末の # の飾りは取り、C# のような語は残す", () => {
    // Arrange・Act
    const blocks = parseMarkdown("# 一\n\n### 三 ###\n\n## C#");

    // Assert
    expect(blocks.map((block) => (block.kind === "heading" ? [block.level, inlineToPlainText(block.content)] : null))).toEqual([[1, "一"], [3, "三"], [2, "C#"]]);
  });

  test("続く行は 1 つの段落にまとめ、空行で段落を分ける", () => {
    // Arrange・Act
    const blocks = parseMarkdown("一行目\n二行目\n\n次の段落");

    // Assert
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind === "paragraph" ? inlineToPlainText(blocks[0].content) : "").toBe("一行目 二行目");
  });

  test("箇条書きと番号つきの箇条書きを分け、字下げした続きの行は同じ項目にする", () => {
    // Arrange・Act
    const blocks = parseMarkdown("- 一\n  続き\n- 二\n\n1. 手順一\n2. 手順二");

    // Assert
    expect(blocks).toHaveLength(2);
    const [bullets, steps] = blocks;
    expect(bullets?.kind === "list" && !bullets.isOrdered ? bullets.items.map(inlineToPlainText) : []).toEqual(["一 続き", "二"]);
    expect(steps?.kind === "list" && steps.isOrdered ? steps.items.map(inlineToPlainText) : []).toEqual(["手順一", "手順二"]);
  });

  test("表は見出しの行と区切りの行のあとを、本体の行にする", () => {
    // Arrange・Act
    const blocks = parseMarkdown("| 名前 | 値 |\n|---|:-:|\n| `a` | 1 |\n| `b` | 2 |\n\n後ろの段落");

    // Assert
    expect(blocks).toHaveLength(2);
    const table = blocks[0];
    expect(table?.kind === "table" ? table.header.map(inlineToPlainText) : []).toEqual(["名前", "値"]);
    expect(table?.kind === "table" ? table.rows.map((row) => row.map(inlineToPlainText)) : []).toEqual([["a", "1"], ["b", "2"]]);
  });

  test("区切りの行が無い縦線の行は、表にしない", () => {
    expect(parseMarkdown("| a | b |")[0]?.kind).toBe("paragraph");
  });

  test("コードの囲みの中は、見出しや表に見える行でも、そのままの文字にする", () => {
    // Arrange・Act
    const blocks = parseMarkdown("```\n# 見出しではない\n| a |\n```\n後");

    // Assert
    expect(blocks[0]).toEqual({ kind: "code", text: "# 見出しではない\n| a |" });
    expect(blocks[1]?.kind).toBe("paragraph");
  });

  test("閉じない囲みは、最後までをコードにする", () => {
    expect(parseMarkdown("```\n一\n二")).toEqual([{ kind: "code", text: "一\n二" }]);
  });

  test("区切り線を読み、CRLF の改行も同じに読む", () => {
    expect(parseMarkdown("---\r\n段落\r\n").map((block) => block.kind)).toEqual(["rule", "paragraph"]);
  });

  test("空の文書は何も出さない", () => {
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("\n\n  \n")).toEqual([]);
  });
});
