import { sharedGuideSource, type GuideSource } from "../../guide/guideSource.ts";
import { renderMarkdownBlocks } from "../../guide/markdownDom.ts";
import { createElement } from "../../layout/dom.ts";
import type { MountPanel } from "../../layout/panelContext.ts";
import "./guide.css";

/**
 * 「説明」のタブ。ロボット PC の lightnav の説明の文書（docs/guide/lightnav-guide.md）を、そのまま読めるように出す。
 * ネットが無くても読める（文書は service-manager が、ロボット PC のファイルから返す）。開くたびに読み直す。
 */
export function mountGuidePanel(container: HTMLElement, guideSource: GuideSource): () => void {
  const section = createElement("section", "guide");
  const heading = createElement("h2", undefined, "説明（lightnav の使い方・走行の調整の項目）");
  const reloadButton = createElement("button", "guide-reload-button", "読み直す");
  reloadButton.type = "button";
  const message = createElement("p", "guide-message");
  message.setAttribute("role", "status");
  message.dataset["guide"] = "message";
  const content = createElement("div", "guide-content");
  content.dataset["guide"] = "content";
  section.append(heading, reloadButton, message, content);
  container.replaceChildren(section);

  /** 読み込みのたびに増やす。画面を閉じた・読み直した後に、前の読み込みの結果を捨てるため。 */
  let loadCounter = 0;

  async function load(): Promise<void> {
    loadCounter += 1;
    const thisLoad = loadCounter;
    reloadButton.disabled = true;
    message.textContent = "説明の文書を読んでいます…";
    message.classList.remove("is-error");
    const outcome = await guideSource.load(true);
    if (thisLoad !== loadCounter) {
      return;
    }
    reloadButton.disabled = false;
    if (outcome.kind === "error") {
      message.textContent = outcome.message;
      message.classList.add("is-error");
      content.replaceChildren();
      return;
    }
    message.textContent = "";
    content.replaceChildren(...renderMarkdownBlocks(outcome.document.blocks));
  }

  reloadButton.addEventListener("click", () => {
    void load();
  });
  void load();

  return () => {
    loadCounter += 1;
    container.replaceChildren();
  };
}

export const mountPanel: MountPanel = (container) => mountGuidePanel(container, sharedGuideSource);
