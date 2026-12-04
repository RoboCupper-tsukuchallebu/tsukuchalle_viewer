import { describe, expect, test } from "vitest";
import { inlineToPlainText, parseMarkdown } from "../src/guide/markdown.ts";
import { buildParameterHelpIndex, findParameterHelp } from "../src/guide/parameterHelp.ts";
import { sampleGuideMarkdown } from "./support/guideFixture.ts";

const indexOf = (markdown: string): ReturnType<typeof buildParameterHelpIndex> => buildParameterHelpIndex(parseMarkdown(markdown));

const tableHeader = "| p | a | b | c | d |\n|---|---|---|---|---|\n";

describe("パラメータ表の読み取り", () => {
  test("見出しのノードの下の表から、5 つの欄を行ごとに取り出す", () => {
    // Arrange
    const index = indexOf(sampleGuideMarkdown);

    // Act
    const help = findParameterHelp(index, "obstacle_monitor", "inflation_radius_m");

    // Assert
    expect(help && inlineToPlainText(help.defaultValue)).toBe("0.30");
    expect(help && inlineToPlainText(help.x13Value)).toBe("0.50");
    expect(help && inlineToPlainText(help.meaning)).toBe("障害物の周りに足す余白（m）。大きいほど離れて避ける");
    expect(help && inlineToPlainText(help.changeableWhileRunning)).toBe("大きくする方向だけ");
  });

  test("ノードごとに分け、同じ名前でも別のノードの行は取り違えない", () => {
    // Arrange
    const index = indexOf(`### node_a\n\n${tableHeader}| \`speed\` | 1 | 2 | A の意味 | はい |\n\n### node_b\n\n${tableHeader}| \`speed\` | 3 | 4 | B の意味 | いいえ |\n`);

    // Act・Assert
    expect(inlineToPlainText(findParameterHelp(index, "node_a", "speed")?.meaning ?? [])).toBe("A の意味");
    expect(inlineToPlainText(findParameterHelp(index, "node_b", "speed")?.meaning ?? [])).toBe("B の意味");
  });

  test("見出しの先頭の名前を使う（「### obstacle_monitor（障害物）」でも `コード` でも読める）", () => {
    // Arrange
    const index = indexOf(`### obstacle_monitor（障害物の判定）\n\n${tableHeader}| \`x\` | 1 | 2 | 3 | 4 |\n\n### \`controller_node\`\n\n${tableHeader}| \`y\` | 1 | 2 | 3 | 4 |\n`);

    // Act・Assert
    expect(findParameterHelp(index, "obstacle_monitor", "x")).toBeDefined();
    expect(findParameterHelp(index, "controller_node", "y")).toBeDefined();
  });

  test("見つからない名前・ノードは undefined（画面は「説明がありません」と出す）", () => {
    // Arrange
    const index = indexOf(sampleGuideMarkdown);

    // Act・Assert
    expect(findParameterHelp(index, "obstacle_monitor", "no_such_parameter")).toBeUndefined();
    expect(findParameterHelp(index, "no_such_node", "inflation_radius_m")).toBeUndefined();
    expect(findParameterHelp(index, "controller_node", "inflation_radius_m")).toBeUndefined();
  });

  test("コードで書いていない名前の行・欄が足りない行は、行として読まない", () => {
    // Arrange
    const index = indexOf(`### node_a\n\n${tableHeader}| plain | 1 | 2 | 3 | 4 |\n| \`short\` | 1 | 2 |\n| \`a\` \`b\` | 1 | 2 | 3 | 4 |\n| \`ok\` | 1 | 2 | 3 | 4 |\n`);

    // Act・Assert
    expect([...(index.get("node_a")?.keys() ?? [])]).toEqual(["ok"]);
  });

  test("「#」「##」の見出しのあとの表は、前のノードのものにしない", () => {
    // Arrange
    const index = indexOf(`### node_a\n\n## 別の章\n\n${tableHeader}| \`x\` | 1 | 2 | 3 | 4 |\n`);

    // Act・Assert
    expect(findParameterHelp(index, "node_a", "x")).toBeUndefined();
  });

  test("「####」の小見出しは、ノードを変えない", () => {
    // Arrange
    const index = indexOf(`### node_a\n\n#### 補足\n\n${tableHeader}| \`x\` | 1 | 2 | 3 | 4 |\n`);

    // Act・Assert
    expect(findParameterHelp(index, "node_a", "x")).toBeDefined();
  });

  test("同じ名前が 2 行あれば先の行を使い、6 つ以上の欄があっても 5 つまでを読む", () => {
    // Arrange
    const index = indexOf("### node_a\n\n| p | a | b | c | d | e |\n|---|---|---|---|---|---|\n| `x` | 1 | 2 | 先 | 4 | 余 |\n| `x` | 1 | 2 | 後 | 4 | 余 |\n");

    // Act
    const help = findParameterHelp(index, "node_a", "x");

    // Assert
    expect(help && inlineToPlainText(help.meaning)).toBe("先");
  });

  test("文書に表が無ければ、何も無い", () => {
    expect(indexOf("# 表の無い文書\n\n段落").size).toBe(0);
  });
});
