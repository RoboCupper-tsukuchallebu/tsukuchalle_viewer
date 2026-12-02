import { requestConfirmation } from "../../control/confirmDialog.ts";
import {
  buildNavConfigChangeRequest,
  navConfigChangeLine,
  navConfigFileValueText,
  navConfigInputText,
  navConfigSaveBlockedReason,
  navConfigWarnings,
  missionRestartBlockedReason,
  navRestartBlockedReason,
  restartConfirmationWarnings,
  savableItems,
  type NavConfigChangeRequest,
  type NavConfigSnapshot,
} from "../../control/navConfig.ts";
import { readNavConfig, readNavLifecycle, restartNav, saveNavConfig } from "../../control/navConfigClient.ts";
import { navLifecyclePollIntervalMs, navLifecycleTimeoutMs, staleThresholdMs } from "../../config.ts";
import { actionRoot } from "../../control/missionClient.ts";
import { missionFeedback } from "../../control/missionResultText.ts";
import { constraintText, tuningNodeLabels, tuningNodes, type TuningItem } from "../../control/lightnavTuning.ts";
import { createElement } from "../../layout/dom.ts";
import type { PanelContext } from "../../layout/panelContext.ts";

/** feedback の古さで押せるかが変わるので、受信がなくても描き直す間隔。 */
const missionAgingRenderIntervalMs = 1000;

type ItemView = { readonly item: TuningItem; readonly fileValue: HTMLElement; readonly input: HTMLInputElement; readonly error: HTMLElement };

function createItemView(item: TuningItem, onInput: (item: TuningItem, text: string) => void): { view: ItemView; element: HTMLElement } {
  const element = createElement("div", "tuning-item");
  const inputId = `nav-config-input-${item.shortName}`;
  const label = createElement("label", "tuning-label", item.label);
  label.htmlFor = inputId;
  const fileValue = createElement("p", "tuning-current");
  fileValue.dataset["navConfig"] = `${item.shortName}-file`;
  const error = createElement("p", "tuning-error");
  error.dataset["navConfig"] = `${item.shortName}-error`;
  const input = createElement("input", "tuning-input");
  input.id = inputId;
  input.type = "number";
  input.inputMode = "decimal";
  input.min = String(item.minimum);
  input.max = String(item.maximum);
  input.step = String(item.step);
  input.dataset["navConfig"] = `${item.shortName}-input`;
  input.addEventListener("input", () => {
    onInput(item, input.value);
  });
  const inputRow = createElement("div", "tuning-input-row");
  inputRow.append(input, createElement("span", "tuning-unit", item.unit));
  element.append(label, fileValue, inputRow, error, createElement("p", "tuning-description", item.description), createElement("p", "tuning-constraint", constraintText(item)));
  return { view: { item, fileValue, input, error }, element };
}

/**
 * lightnav の設定の保存の区画（Issue #27）。書き込み先は robot.local.yaml（robot.yaml は書かない）。
 * 書き込みのスイッチと確認の画面（変更前 → 変更後）を通して service-manager に保存させ、書いた差分を出す。
 * 反映は nav の起動し直し（ロボットが止まるので、別の確認の画面）。起動し直したあと、ノードが active になったかを確かめて出す。
 */
export function mountNavConfigSection(container: HTMLElement, context: PanelContext): () => void {
  const hasWritingConnection = context.connections.writing !== null;
  const touchedTexts = new Map<string, string>();
  const itemViews: ItemView[] = [];
  let snapshot: NavConfigSnapshot | undefined;
  let isBusy = false;
  let isDisposed = false;

  const section = createElement("section", "nav-config");
  section.append(createElement("h2", undefined, "走行の設定を設定ファイルに保存"));
  section.append(
    createElement(
      "p",
      undefined,
      "上の調整は、走行中に変えるだけで、nav を起動し直すと設定ファイルの値に戻ります。ここでは、設定ファイルに残します。robot.yaml は書き換えず、同じ場所の robot.local.yaml（無ければ作ります）に重ねて書きます。大きくする方向にしか変えられない値も、ここでは小さくできます。書いたあと、nav を起動し直すまで、動いているロボットには反映されません。",
    ),
  );
  const loadLine = createElement("p", "tuning-reason");
  loadLine.dataset["navConfig"] = "load";
  const reasonLine = createElement("p", "tuning-reason");
  reasonLine.dataset["navConfig"] = "reason";
  const resultBox = createElement("div", "tuning-result");
  resultBox.setAttribute("role", "status");
  resultBox.dataset["navConfig"] = "result";
  const diffBlock = createElement("pre", "nav-config-diff");
  diffBlock.dataset["navConfig"] = "diff";
  diffBlock.hidden = true;
  const saveButton = createElement("button", "tuning-button", "robot.local.yaml に保存");
  const resetButton = createElement("button", "tuning-button", "入力を戻す");
  const reloadButton = createElement("button", "tuning-button", "設定ファイルを読み直す");
  const restartButton = createElement("button", "tuning-button", "nav を起動し直して反映");
  for (const button of [saveButton, resetButton, reloadButton, restartButton]) {
    button.type = "button";
  }
  saveButton.dataset["navConfig"] = "save";
  restartButton.dataset["navConfig"] = "restart";
  const restartReasonLine = createElement("p", "tuning-reason");
  restartReasonLine.dataset["navConfig"] = "restart-reason";

  for (const node of tuningNodes) {
    const items = savableItems.filter((item) => item.node === node);
    if (items.length === 0) {
      continue;
    }
    const group = createElement("div", "tuning-group");
    group.append(createElement("h3", undefined, tuningNodeLabels[node]));
    for (const item of items) {
      const created = createItemView(item, (changedItem, text) => {
        touchedTexts.set(changedItem.parameterName, text);
        render();
      });
      itemViews.push(created.view);
      group.append(created.element);
    }
    section.append(group);
  }
  const saveButtons = createElement("div", "tuning-buttons");
  saveButtons.append(saveButton, resetButton, reloadButton);
  const restartButtons = createElement("div", "tuning-buttons");
  restartButtons.append(restartButton);
  section.append(loadLine, reasonLine, saveButtons, resultBox, diffBlock, restartReasonLine, restartButtons);

  const changeRequest = (): NavConfigChangeRequest => (snapshot === undefined ? { inputErrors: new Map(), changes: [] } : buildNavConfigChangeRequest(touchedTexts, snapshot));

  function saveBlockedReason(request: NavConfigChangeRequest): string | null {
    return navConfigSaveBlockedReason({ isWriteEnabled: context.writeGate.isEnabled, hasWritingConnection, isBusy, snapshot, request });
  }

  /** mission の feedback の状態が新しくて、走行中・計画中・一時停止中なら、その理由（service-manager も goal の状態を見て断る）。 */
  function missionReason(): string | null {
    const topic = `${actionRoot}/feedback`;
    const entry = context.topicStore.get(topic);
    return missionRestartBlockedReason(entry === undefined ? undefined : missionFeedback(entry.value)["state"], context.topicStore.ageMs(topic), staleThresholdMs.status);
  }

  function restartBlockedReason(): string | null {
    return navRestartBlockedReason({ isWriteEnabled: context.writeGate.isEnabled, hasWritingConnection, isBusy, missionReason: missionReason() });
  }

  function render(): void {
    if (isDisposed) {
      return;
    }
    const request = changeRequest();
    for (const view of itemViews) {
      view.fileValue.textContent = navConfigFileValueText(view.item, snapshot);
      view.error.textContent = request.inputErrors.get(view.item.parameterName) ?? "";
      if (!touchedTexts.has(view.item.parameterName) && snapshot !== undefined) {
        view.input.value = navConfigInputText(view.item, snapshot);
      }
      view.input.disabled = snapshot === undefined || isBusy;
    }
    const saveReason = saveBlockedReason(request);
    saveButton.disabled = saveReason !== null;
    reasonLine.textContent = saveReason ?? "";
    resetButton.disabled = touchedTexts.size === 0;
    reloadButton.disabled = isBusy;
    const restartReason = restartBlockedReason();
    restartButton.disabled = restartReason !== null;
    restartReasonLine.textContent = restartReason ?? "";
  }

  function showResult(messages: readonly string[], isError: boolean): void {
    resultBox.replaceChildren(...messages.map((message) => createElement("p", undefined, message)));
    resultBox.classList.toggle("is-error", isError);
  }

  async function load(): Promise<void> {
    const outcome = await readNavConfig();
    if (isDisposed) {
      return;
    }
    if (outcome.kind === "ok") {
      snapshot = outcome.value;
      loadLine.textContent = "";
    } else {
      snapshot = undefined;
      loadLine.textContent = outcome.message;
    }
    render();
  }

  async function handleSaveClick(): Promise<void> {
    const request = changeRequest();
    const baseSnapshot = snapshot;
    if (saveBlockedReason(request) !== null || baseSnapshot === undefined) {
      return;
    }
    const isConfirmed = await requestConfirmation({
      title: "設定ファイル（robot.local.yaml）に保存する",
      lines: request.changes.map(navConfigChangeLine),
      warnings: navConfigWarnings(request.changes),
      confirmLabel: "保存する",
    });
    // 確認の画面を開いている間に、スイッチが無効になる・ファイルを読み直す・入力が変わることがある。
    if (!isConfirmed || isDisposed || saveBlockedReason(changeRequest()) !== null || snapshot?.sha256 !== baseSnapshot.sha256) {
      return;
    }
    isBusy = true;
    render();
    const outcome = await saveNavConfig(baseSnapshot, request.changes);
    isBusy = false;
    if (outcome.kind === "ok") {
      const savedNames = new Set(outcome.value.changes.map((change) => `/${change.node}.${change.name}`));
      savedNames.forEach((name) => touchedTexts.delete(name));
      const backupText = outcome.value.backupName === null ? "robot.local.yaml を新しく作りました。" : `元の robot.local.yaml は ${outcome.value.backupName} に写しました。`;
      showResult([`保存しました。${backupText}`, "動いているロボットには、nav を起動し直すまで反映されません。"], false);
      diffBlock.textContent = outcome.value.diff;
      diffBlock.hidden = false;
    } else {
      showResult([outcome.message], true);
      diffBlock.hidden = true;
    }
    await load();
  }

  async function handleRestartClick(): Promise<void> {
    if (restartBlockedReason() !== null) {
      return;
    }
    const isConfirmed = await requestConfirmation({
      title: "nav を起動し直す",
      lines: ["nav（safety_gate・controller などの自動走行）を起動し直して、設定ファイルの値を読み直させます。"],
      warnings: [...restartConfirmationWarnings],
      confirmLabel: "起動し直す",
    });
    if (!isConfirmed || isDisposed || restartBlockedReason() !== null) {
      return;
    }
    isBusy = true;
    render();
    const outcome = await restartNav();
    if (outcome.kind === "error") {
      isBusy = false;
      showResult([outcome.message], true);
      render();
      return;
    }
    await waitForActiveNodes();
    isBusy = false;
    render();
  }

  /** 起動し直したあと、ノードがすべて active になるまで（上限まで）読み、結果を出す。compose の成功だけでは、起動し直せたとは言わない。 */
  async function waitForActiveNodes(): Promise<void> {
    const deadline = Date.now() + navLifecycleTimeoutMs;
    showResult(["nav を起動し直しました。ノードが active になるのを待っています。"], false);
    let lastNodes: ReadonlyMap<string, string | null> = new Map();
    while (!isDisposed && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, navLifecyclePollIntervalMs));
      const lifecycle = await readNavLifecycle();
      if (lifecycle.kind === "ok") {
        lastNodes = lifecycle.value.nodes;
        if (lifecycle.value.isAllActive) {
          showResult(["nav を起動し直しました。すべてのノードが active です。上の「今の値」は、少し待つと読み直されます。"], false);
          return;
        }
      }
    }
    if (isDisposed) {
      return;
    }
    const notActive = [...lastNodes].filter(([, state]) => state !== "active").map(([name, state]) => `${name}: ${state ?? "読めません"}`);
    showResult(
      [
        `起動し直しましたが、${String(navLifecycleTimeoutMs / 1000)} 秒たってもノードが active になっていません。ロボットは走れない状態かもしれません。`,
        notActive.length === 0 ? "ノードの状態を読めませんでした。" : `active でないノード: ${notActive.join(" / ")}`,
        "設定値がノードに拒まれた可能性があります。ロボットのログを確認してください（robot.local.yaml.bak-*-viewer で元に戻せます）。",
      ],
      true,
    );
  }

  saveButton.addEventListener("click", () => {
    void handleSaveClick();
  });
  restartButton.addEventListener("click", () => {
    void handleRestartClick();
  });
  resetButton.addEventListener("click", () => {
    touchedTexts.clear();
    render();
  });
  reloadButton.addEventListener("click", () => {
    void load();
  });

  container.append(section);
  const unsubscribeWriteGate = context.writeGate.subscribe(render);
  const unsubscribeFeedback = context.topicStore.subscribe(`${actionRoot}/feedback`, render);
  // feedback が出なくなったら（mission が終わったら）、古さで押せるようになる。受信がなくても描き直す。
  const agingTimer = window.setInterval(render, missionAgingRenderIntervalMs);
  if (!hasWritingConnection) {
    showResult(["閲覧先を変えているので、この画面は使えません"], true);
  }
  render();
  void load();

  return () => {
    isDisposed = true;
    window.clearInterval(agingTimer);
    unsubscribeFeedback();
    unsubscribeWriteGate();
    section.remove();
  };
}
