// 手動区間（MANUAL）から自動に戻すボタン（lightweight-nav-stack Issue #108、PR #135）。
// パッドの X と同じ /lightnav/mission/resume_manual（std_srvs/Trigger）を書き込み用の接続で呼ぶ。
// 受け付けられるとロボットが次の点へ自分で走り出すので、送る前に確認の画面を出し、書き込みのスイッチが有効なときだけ押せる。
import type { ViewerConnections } from "../connection/connections.ts";
import type { TopicStore } from "../store/topicStore.ts";
import { requestConfirmation } from "./confirmDialog.ts";
import { actionRoot, MissionClient, record } from "./missionClient.ts";
import { missionFeedback } from "./missionResultText.ts";
import type { WriteGate } from "./writeGate.ts";

export const resumeManualServiceName = "/lightnav/mission/resume_manual";
const manualState = "MANUAL";
const feedbackTopic = `${actionRoot}/feedback`;

export type ManualResumeContext = { connections: ViewerConnections; topicStore: TopicStore; writeGate: WriteGate };
export type ManualResumeControl = { element: HTMLElement; dispose(): void };

function feedbackState(value: unknown): unknown {
  return missionFeedback(value)["state"];
}

export function createManualResumeControl({ connections, topicStore, writeGate }: ManualResumeContext): ManualResumeControl {
  const client = new MissionClient(connections.writing);
  const element = document.createElement("div");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset["control"] = "resume-manual";
  button.textContent = "手動区間から自動に戻る";
  const result = document.createElement("p");
  result.setAttribute("role", "status");
  result.dataset["role"] = "resume-manual-result";
  element.append(button, result);

  let isManual = feedbackState(topicStore.get(feedbackTopic)?.value) === manualState;
  const canSend = () => writeGate.isEnabled && connections.writing?.state === "connected";
  const render = () => {
    button.hidden = !isManual;
    button.disabled = !canSend();
  };

  const resume = async () => {
    const isConfirmed = await requestConfirmation({
      title: "手動区間から自動に戻る",
      lines: ["パッドの X と同じ操作です。今の位置から次の点へ経路を計画し直します。"],
      warnings: ["ロボットが次の点へ自分で走り出します。周りに人や物が無いことを確かめてください。"],
      confirmLabel: "自動に戻る",
    });
    // 確認の間に手動区間を抜けた・スイッチを切った・接続が切れたときは送らない。
    if (!isConfirmed || !isManual || !canSend()) return;
    try {
      const response = record(await client.trigger("resume_manual"));
      const message = typeof response["message"] === "string" ? response["message"] : "";
      result.textContent = response["success"] === true ? `自動に戻しました: ${message}` : `自動に戻せません: ${message || "理由なし"}`;
    } catch (error) {
      result.textContent = `自動に戻せません: ${error instanceof Error ? error.message : String(error)}`;
    }
  };
  button.addEventListener("click", () => { void resume(); });

  const releases = [
    topicStore.subscribe(feedbackTopic, (entry) => {
      isManual = feedbackState(entry.value) === manualState;
      render();
    }),
    writeGate.subscribe(render),
  ];
  if (connections.writing) releases.push(connections.writing.on("stateChanged", render));
  render();
  return {
    element,
    dispose: () => { releases.forEach((release) => { release(); }); },
  };
}
