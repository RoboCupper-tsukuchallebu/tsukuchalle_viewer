import { createElement } from "../layout/dom.ts";
import type { InlineNode, MarkdownBlock, TableCells } from "./markdown.ts";

/**
 * Markdown のブロックを、DOM の要素にする。文書の文字は textContent だけで入れる（innerHTML は使わない）。
 * 文書に HTML が書いてあっても、書いたままの文字として出るだけで、要素にはならない。リンクは作らない（文字だけ）。
 */

/** 行の中のノードを、親に足す。 */
export function appendInlineNodes(parent: HTMLElement, nodes: readonly InlineNode[]): void {
  for (const node of nodes) {
    if (node.kind === "text") {
      parent.append(document.createTextNode(node.text));
    } else if (node.kind === "code") {
      parent.append(createElement("code", undefined, node.text));
    } else {
      const bold = createElement("strong");
      appendInlineNodes(bold, node.children);
      parent.append(bold);
    }
  }
}

function createTable(header: TableCells, rows: readonly TableCells[]): HTMLElement {
  const wrapper = createElement("div", "guide-table-wrapper");
  const table = createElement("table", "guide-table");
  const headerRow = createElement("tr");
  for (const cell of header) {
    const headerCell = createElement("th");
    appendInlineNodes(headerCell, cell);
    headerRow.append(headerCell);
  }
  const head = createElement("thead");
  head.append(headerRow);
  table.append(head);
  const body = createElement("tbody");
  for (const row of rows) {
    const bodyRow = createElement("tr");
    for (const cell of row) {
      const bodyCell = createElement("td");
      appendInlineNodes(bodyCell, cell);
      bodyRow.append(bodyCell);
    }
    body.append(bodyRow);
  }
  table.append(body);
  wrapper.append(table);
  return wrapper;
}

function createBlockElement(block: MarkdownBlock): HTMLElement {
  switch (block.kind) {
    case "heading": {
      // パネルの見出しが h2 なので、文書の # は h3、## は h4 … 最大で h6。
      const element = createElement(`h${String(Math.min(block.level + 2, 6))}` as "h3" | "h4" | "h5" | "h6");
      appendInlineNodes(element, block.content);
      return element;
    }
    case "paragraph": {
      const element = createElement("p");
      appendInlineNodes(element, block.content);
      return element;
    }
    case "list": {
      const list = createElement(block.isOrdered ? "ol" : "ul");
      for (const item of block.items) {
        const listItem = createElement("li");
        appendInlineNodes(listItem, item);
        list.append(listItem);
      }
      return list;
    }
    case "table":
      return createTable(block.header, block.rows);
    case "code": {
      const pre = createElement("pre", "guide-code");
      pre.append(createElement("code", undefined, block.text));
      return pre;
    }
    case "rule":
      return createElement("hr");
  }
}

export function renderMarkdownBlocks(blocks: readonly MarkdownBlock[]): HTMLElement[] {
  return blocks.map(createBlockElement);
}
