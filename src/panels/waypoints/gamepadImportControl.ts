// Waypoints パネルの「ゲームパッドの点を取り込む」。3D と共有する取得元（gamepadWaypointSource）から読む
// （3D パネルが開いていなくても、取得元が閲覧用の接続で購読する）。書き込み用の接続は使わず、
// 取り込みは「読み込み方」（置き換え・後ろに足す・前に足す。Issue #45）に従って一覧に入れるだけで、送信しない。
import { requestConfirmation } from "../../control/confirmDialog.ts";
import { acquireGamepadWaypointSource } from "../../control/gamepadWaypointSource.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import { waypointStore } from "../../store/waypointStore.ts";
import { describeReceived, evaluateGamepadSnapshot } from "./gamepadImport.ts";
import type { ImportModeControl } from "./importModeControl.ts";
import { describeImportConfirmation, importModeLabels, planImport } from "./waypointMerge.ts";

/** 「○秒前」の表示を進める間隔。 */
const clockRefreshIntervalMs = 1000;
const importButtonText = "ゲームパッドの点を取り込む";
export const mappingNoticeText =
  "地図作り（mapping）中に登録した点は最適化前の座標なので、ずれることがあります（lightnav の refine_waypoints を通すと直ります）。";

export type GamepadImportControl = {
  element: HTMLElement;
  dispose: () => void;
};

export function createGamepadImportControl(context: PanelContext, importMode: ImportModeControl): GamepadImportControl {
  const element = document.createElement("div");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = importButtonText;
  const mappingNotice = document.createElement("p");
  mappingNotice.textContent = mappingNoticeText;
  const statusLine = document.createElement("p");
  statusLine.dataset["role"] = "gamepad-import-reason";
  const receivedLine = document.createElement("p");
  receivedLine.dataset["role"] = "gamepad-import-received";
  element.append(button, mappingNotice, receivedLine, statusLine);

  /** 3D と共有する取得元。今の wire の購読が始まってから届いた値だけを持つ（ストアの古い値は使わない）。 */
  const source = acquireGamepadWaypointSource(context.connections.viewing, context.topicStore);
  let importedMessage = "";
  let isDisposed = false;

  function render(): void {
    const snapshot = source.snapshot();
    const evaluation = evaluateGamepadSnapshot(snapshot);
    button.disabled = !evaluation.isReady;
    statusLine.textContent = [evaluation.isReady ? "" : evaluation.reason, importedMessage].filter((text) => text !== "").join(" ");
    receivedLine.textContent = describeReceived(snapshot.latest, Date.now());
  }

  async function importPoints(): Promise<void> {
    const evaluation = evaluateGamepadSnapshot(source.snapshot());
    if (!evaluation.isReady) {
      render();
      return;
    }
    const mode = importMode.mode();
    const current = waypointStore.get();
    const currentStart = { index: waypointStore.startIndex(), isChosen: waypointStore.isStartChosen() };
    const plan = planImport(current, currentStart, evaluation.points, mode);
    if (current.length > 0) {
      const request = describeImportConfirmation({
        title: "ゲームパッドの点の取り込み", sourcePhrase: "ゲームパッドの", current, currentStart, incomingCount: evaluation.points.length, mode, plan,
      });
      const isConfirmed = await requestConfirmation({
        ...request,
        lines: [...request.lines, "取り込む点の到達半径はすべて 0（mission の既定）になります。"],
        warnings: [mappingNoticeText, ...(request.warnings ?? [])],
      });
      if (!isConfirmed || isDisposed) return;
      // 確認している間に、点が変わった・サービスが止まった・一覧が変わったときは、確認した内容と違うので取り込まない。
      const afterConfirmation = evaluateGamepadSnapshot(source.snapshot());
      if (!afterConfirmation.isReady || JSON.stringify(afterConfirmation.points) !== JSON.stringify(evaluation.points)) {
        importedMessage = "確認している間に点が変わった（またはサービスが止まった）ため、取り込みませんでした。";
        render();
        return;
      }
      if (waypointStore.get() !== current || waypointStore.startIndex() !== currentStart.index || waypointStore.isStartChosen() !== currentStart.isChosen) {
        importedMessage = "確認している間に一覧が変わったため、取り込みませんでした。";
        render();
        return;
      }
    }
    const howText = current.length === 0 || mode === "replace" ? "" : `（${importModeLabels[mode]}。合わせて ${String(plan.points.length)} 点）`;
    importedMessage = `ゲームパッドの ${String(evaluation.points.length)} 点を取り込みました${howText}。送信はしていません。`;
    waypointStore.replaceAll(plan.points, plan.startIndex, plan.isStartChosen);
    render();
  }

  button.addEventListener("click", () => { void importPoints(); });
  const stopListening = source.subscribe(() => {
    importedMessage = "";
    render();
  });
  // 「○秒前」を進める。
  const clockTimer = setInterval(render, clockRefreshIntervalMs);
  render();
  return {
    element,
    dispose: () => {
      isDisposed = true;
      clearInterval(clockTimer);
      stopListening();
      source.release();
    },
  };
}
