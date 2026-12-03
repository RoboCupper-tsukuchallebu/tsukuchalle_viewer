// Waypoints パネルの「ゲームパッドの点を取り込む」。閲覧用の接続で /lightnav/gamepad_waypoints を自分で購読する
// （3D パネルが開いていなくても使えるように）。書き込み用の接続は使わず、取り込みは一覧を置き換えるだけで送信しない。
import { topicNames } from "../../config.ts";
import { requestConfirmation } from "../../control/confirmDialog.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import { waypointStore } from "../../store/waypointStore.ts";
import { evaluateGamepadImport } from "./gamepadImport.ts";

const importButtonText = "ゲームパッドの点を取り込む";
export const mappingNoticeText =
  "地図作り（mapping）中に登録した点は最適化前の座標なので、ずれることがあります（lightnav の refine_waypoints を通すと直ります）。";

export type GamepadImportControl = {
  element: HTMLElement;
  dispose: () => void;
};

export function createGamepadImportControl(context: PanelContext): GamepadImportControl {
  const viewing = context.connections.viewing;
  const topic = topicNames.gamepadWaypoints;
  const element = document.createElement("div");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = importButtonText;
  const mappingNotice = document.createElement("p");
  mappingNotice.textContent = mappingNoticeText;
  const statusLine = document.createElement("p");
  statusLine.dataset["role"] = "gamepad-import-reason";
  element.append(button, mappingNotice, statusLine);

  /**
   * 最後に受け取った Path。購読の参照カウントのため、誰かが既に購読中なら、再購読しても最後の 1 通は届かない。
   * その場合に限り、ストアの値（購読中なので新しい）で始める。誰も購読していなかったときは、ストアの古い値
   * （取り消されたあとの値かもしれない）を使わず、購読後に届いた値だけを使う。
   */
  let latestValue: unknown = viewing.isSubscribedToTopic(topic) ? context.topicStore.get(topic)?.value : undefined;
  let importedMessage = "";
  let isDisposed = false;

  function render(): void {
    const evaluation = evaluateGamepadImport(latestValue);
    button.disabled = !evaluation.isReady;
    statusLine.textContent = evaluation.isReady ? importedMessage : evaluation.reason;
  }

  async function importPoints(): Promise<void> {
    const evaluation = evaluateGamepadImport(latestValue);
    if (!evaluation.isReady) {
      render();
      return;
    }
    const currentCount = waypointStore.get().length;
    if (currentCount > 0) {
      const isConfirmed = await requestConfirmation({
        title: "ゲームパッドの点の取り込み",
        lines: [
          `今の一覧の ${currentCount} 点を、ゲームパッドの ${evaluation.points.length} 点で置き換えます（追記ではありません）。`,
          "到達半径はすべて 0（mission の既定）になります。送信はしません。",
        ],
        warnings: [mappingNoticeText],
        confirmLabel: "置き換える",
      });
      if (!isConfirmed || isDisposed) return;
    }
    importedMessage = `ゲームパッドの ${evaluation.points.length} 点を取り込みました。送信はしていません。`;
    waypointStore.replaceAll(evaluation.points);
    render();
  }

  button.addEventListener("click", () => { void importPoints(); });
  const releaseTopic = viewing.subscribeToTopic(topic);
  const releaseListener = context.topicStore.subscribe(topic, (entry) => {
    latestValue = entry.value;
    importedMessage = "";
    render();
  });
  render();
  return {
    element,
    dispose: () => {
      isDisposed = true;
      releaseListener();
      releaseTopic();
    },
  };
}
