import { requestConfirmation } from "../../control/confirmDialog.ts";
import {
  buildTuningChangeRequest,
  changeLine,
  confirmationWarnings,
  constraintText,
  formatTuningInputText,
  formatTuningValue,
  isTuningReadingStale,
  itemsOfNode,
  tuningApplyBlockedReason,
  tuningNodeLabels,
  tuningNodes,
  type TuningChangeRequest,
  type TuningItem,
} from "../../control/lightnavTuning.ts";
import { sharedGuideSource, type GuideSource } from "../../guide/guideSource.ts";
import { createElement } from "../../layout/dom.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import { LightnavTuningSession } from "./lightnavTuningSession.ts";
import { createParameterHelpToggle } from "./parameterHelpView.ts";

type ItemView = {
  readonly item: TuningItem;
  readonly current: HTMLElement;
  readonly input: HTMLInputElement | undefined;
  readonly error: HTMLElement;
};

function dataElement<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, item: TuningItem, role: string, text?: string): HTMLElementTagNameMap[Tag] {
  const element = createElement(tag, className, text);
  element.dataset["tuning"] = `${item.shortName}-${role}`;
  return element;
}

function createItemView(
  item: TuningItem,
  guideSource: GuideSource,
  onInput: (item: TuningItem, text: string) => void,
): { view: ItemView; element: HTMLElement } {
  const element = createElement("div", "tuning-item");
  const inputId = `tuning-input-${item.shortName}`;
  const label = createElement("label", "tuning-label", item.label);
  const help = createParameterHelpToggle(item, guideSource);
  const titleRow = createElement("div", "tuning-title-row");
  const current = dataElement("p", "tuning-current", item, "current");
  const error = dataElement("p", "tuning-error", item, "error");
  const description = createElement("p", "tuning-description", item.description);
  const constraint = dataElement("p", "tuning-constraint", item, "constraint", constraintText(item));
  let input: HTMLInputElement | undefined;
  if (item.direction === "read-only") {
    titleRow.append(createElement("h4", "tuning-heading", item.label), help.button);
    element.append(titleRow, help.box, current, description, constraint);
  } else {
    input = dataElement("input", "tuning-input", item, "input");
    input.id = inputId;
    input.type = "number";
    input.inputMode = "decimal";
    input.min = String(item.minimum);
    input.max = String(item.maximum);
    input.step = String(item.step);
    label.htmlFor = inputId;
    const unit = createElement("span", "tuning-unit", item.unit);
    const inputRow = createElement("div", "tuning-input-row");
    inputRow.append(input, unit);
    input.addEventListener("input", () => {
      onInput(item, input?.value ?? "");
    });
    titleRow.append(label, help.button);
    element.append(titleRow, help.box, current, inputRow, error, description, constraint);
  }
  return { view: { item, current, input, error }, element };
}

/**
 * lightnav の走行の調整の区画（Issue #25）。
 * 障害物を膨らませる幅・避ける線・死角と記憶・waypoint の到達半径を、今の値の表示・入力・確認の画面つきで変える。
 * 範囲や方向の制約を最後に守るのはロボット側のノードで、ここの検査は防護ではない。
 */
export function mountLightnavTuningSection(container: HTMLElement, context: PanelContext, guideSource: GuideSource = sharedGuideSource): () => void {
  const writingClient = context.connections.writing;
  /** 触った入力欄の文字。触るまでは今の値に合わせて動く。 */
  const touchedTexts = new Map<string, string>();
  const itemViews: ItemView[] = [];

  const section = createElement("section", "lightnav-tuning");
  section.append(createElement("h2", undefined, "lightnav の走行の調整"));
  section.append(
    createElement(
      "p",
      undefined,
      "障害物の判定の範囲・避ける線・速さ・死角と記憶・waypoint の到達半径を、走行中に変えます。ここで変えた値は設定ファイルには保存されません。ロボット側を起動し直すと、設定ファイルの値に戻ります。設定ファイルに保存するときは、下の「走行の設定を設定ファイルに保存」を使います。",
    ),
  );

  const reasonLine = createElement("p", "tuning-reason");
  reasonLine.dataset["tuning"] = "reason";
  const resultBox = createElement("div", "tuning-result");
  resultBox.setAttribute("role", "status");
  resultBox.dataset["tuning"] = "result";
  const applyButton = createElement("button", "tuning-button", "調整を適用");
  applyButton.type = "button";
  const resetButton = createElement("button", "tuning-button", "入力を戻す");
  resetButton.type = "button";
  const buttons = createElement("div", "tuning-buttons");
  buttons.append(applyButton, resetButton);

  for (const node of tuningNodes) {
    const group = createElement("div", "tuning-group");
    group.append(createElement("h3", undefined, tuningNodeLabels[node]));
    for (const item of itemsOfNode(node)) {
      const created = createItemView(item, guideSource, (changedItem, text) => {
        touchedTexts.set(changedItem.parameterName, text);
        render();
      });
      itemViews.push(created.view);
      group.append(created.element);
    }
    section.append(group);
  }
  section.append(reasonLine, buttons, resultBox);

  const session = new LightnavTuningSession(writingClient, () => {
    render();
  });

  function currentValues(): Map<string, number> {
    return new Map([...session.readings].map(([name, reading]) => [name, reading.value]));
  }

  function changeRequest(): TuningChangeRequest {
    return buildTuningChangeRequest(touchedTexts, currentValues());
  }

  function blockedReason(request: TuningChangeRequest): string | null {
    const nowMs = Date.now();
    return tuningApplyBlockedReason({
      isWriteEnabled: context.writeGate.isEnabled,
      hasWritingConnection: writingClient !== null,
      isWritingConnected: session.isConnected,
      isParametersAdvertised: session.isParametersAdvertised,
      isWaitingForResponse: session.isWaitingForResponse,
      request,
      hasStaleTarget: request.changes.some(({ item }) => isTuningReadingStale(session.readings.get(item.parameterName), nowMs)),
    });
  }

  function renderItem(view: ItemView, request: TuningChangeRequest, nowMs: number): void {
    const reading = session.readings.get(view.item.parameterName);
    const isStale = isTuningReadingStale(reading, nowMs) || !session.isConnected;
    if (reading === undefined) {
      view.current.textContent = view.item.isOptionalOnRobot ? "今の値: 読めていません（この版のロボットには無いかもしれません）" : "今の値: 読めていません";
    } else {
      view.current.textContent = `今の値: ${formatTuningValue(view.item, reading.value)}${isStale ? "（古い）" : ""}`;
    }
    view.error.textContent = request.inputErrors.get(view.item.parameterName) ?? "";
    if (view.input === undefined) {
      return;
    }
    const touchedText = touchedTexts.get(view.item.parameterName);
    if (touchedText === undefined && reading !== undefined) {
      view.input.value = formatTuningInputText(view.item, reading.value);
    }
    view.input.disabled = reading === undefined || session.isWaitingForResponse;
  }

  function render(): void {
    const request = changeRequest();
    const nowMs = Date.now();
    itemViews.forEach((view) => {
      renderItem(view, request, nowMs);
    });
    const reason = blockedReason(request);
    applyButton.disabled = reason !== null;
    resetButton.disabled = touchedTexts.size === 0;
    reasonLine.textContent = reason ?? "";
  }

  function showResult(messages: readonly string[], isError: boolean): void {
    resultBox.replaceChildren(...messages.map((message) => createElement("p", undefined, message)));
    resultBox.classList.toggle("is-error", isError);
  }

  async function handleApplyClick(): Promise<void> {
    const request = changeRequest();
    if (blockedReason(request) !== null) {
      return;
    }
    const isConfirmed = await requestConfirmation({
      title: "lightnav の走行の調整を変える",
      lines: request.changes.map(changeLine),
      warnings: confirmationWarnings(request.changes),
      confirmLabel: "変える",
    });
    // 確認の画面を開いている間に、スイッチが無効になる・接続が切れる・入力が変わることがある。
    if (!isConfirmed || blockedReason(changeRequest()) !== null) {
      return;
    }
    // 確認の画面を開いている間に、ロボットの値が変わっていたら、確認した内容では送らない。
    const hasRobotValueChanged = request.changes.some(({ item, before }) => session.readings.get(item.parameterName)?.value !== before);
    if (hasRobotValueChanged) {
      showResult(["ロボットの値が変わったので、送りませんでした。もう一度確認してください"], true);
      render();
      return;
    }
    const outcome = await session.apply(request.changes);
    showResult(outcome.messages, outcome.isError);
    // 入力を捨ててよいのは、ロボットが受け付けた項目だけ（拒否・応答なし・切断では残す）。
    outcome.acceptedParameterNames.forEach((name) => touchedTexts.delete(name));
    render();
  }

  applyButton.addEventListener("click", () => {
    void handleApplyClick();
  });
  resetButton.addEventListener("click", () => {
    touchedTexts.clear();
    render();
  });

  container.append(section);
  const unsubscribeWriteGate = context.writeGate.subscribe(render);
  if (writingClient === null) {
    showResult(["閲覧先を変えているので、書き込み用の接続がありません。この画面は使えません"], true);
  }
  render();
  session.start();

  return () => {
    session.dispose();
    unsubscribeWriteGate();
    section.remove();
  };
}
