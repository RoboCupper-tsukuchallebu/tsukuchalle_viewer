import type { TuningItem } from "../../control/lightnavTuning.ts";
import type { InlineNode } from "../../guide/markdown.ts";
import { appendInlineNodes } from "../../guide/markdownDom.ts";
import type { GuideSource } from "../../guide/guideSource.ts";
import { findParameterHelp, type ParameterHelp } from "../../guide/parameterHelp.ts";
import { createElement } from "../../layout/dom.ts";

export const noHelpText = "説明がありません";
const loadingText = "説明を読んでいます…";

/** 「？」で開く説明の行。文書に書いてあるまま、欄の名前をつけて出す。 */
const helpRows: readonly { readonly label: string; readonly pick: (help: ParameterHelp) => readonly InlineNode[] }[] = [
  { label: "意味", pick: (help) => help.meaning },
  { label: "既定値", pick: (help) => help.defaultValue },
  { label: "X13 の値", pick: (help) => help.x13Value },
  { label: "走行中に変更", pick: (help) => help.changeableWhileRunning },
];

function createHelpList(help: ParameterHelp): HTMLElement {
  const list = createElement("dl", "tuning-help-list");
  for (const row of helpRows) {
    const cell = row.pick(help);
    const value = createElement("dd");
    if (cell.length === 0) {
      value.textContent = "—";
    } else {
      appendInlineNodes(value, cell);
    }
    list.append(createElement("dt", undefined, row.label), value);
  }
  return list;
}

export type ParameterHelpToggle = {
  /** 項目の名前の横に置く「？」ボタン。 */
  readonly button: HTMLButtonElement;
  /** ボタンの下に置く、説明の箱。閉じているあいだは hidden。 */
  readonly box: HTMLElement;
};

/**
 * 項目の「？」ボタンと説明の箱。押すと、説明の文書（ロボット PC から読む）のパラメータ表から、この項目の行を探して出す。
 * もう一度押すと閉じる。表に行が無ければ「説明がありません」、文書を読めなければその理由を出す。
 */
export function createParameterHelpToggle(item: TuningItem, guideSource: GuideSource): ParameterHelpToggle {
  const button = createElement("button", "tuning-help-button", "？");
  button.type = "button";
  button.dataset["tuning"] = `${item.shortName}-help-button`;
  button.setAttribute("aria-label", `${item.label}の説明`);
  button.setAttribute("aria-expanded", "false");
  const box = createElement("div", "tuning-help");
  box.dataset["tuning"] = `${item.shortName}-help`;
  box.hidden = true;
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", `${item.label}の説明`);

  /** 押すたびに増やす。読み込み中に閉じた・開き直したときに、前の読み込みの結果を捨てるため。 */
  let openCounter = 0;

  async function open(): Promise<void> {
    openCounter += 1;
    const thisOpen = openCounter;
    box.hidden = false;
    button.setAttribute("aria-expanded", "true");
    box.replaceChildren(createElement("p", "tuning-help-message", loadingText));
    const outcome = await guideSource.load();
    if (thisOpen !== openCounter) {
      return;
    }
    if (outcome.kind === "error") {
      box.replaceChildren(createElement("p", "tuning-help-message is-error", outcome.message));
      return;
    }
    const help = findParameterHelp(outcome.document.parameterHelp, item.node, item.shortName);
    box.replaceChildren(help === undefined ? createElement("p", "tuning-help-message", noHelpText) : createHelpList(help));
  }

  function close(): void {
    openCounter += 1;
    box.hidden = true;
    button.setAttribute("aria-expanded", "false");
    box.replaceChildren();
  }

  button.addEventListener("click", () => {
    if (box.hidden) {
      void open();
    } else {
      close();
    }
  });
  return { button, box };
}
