// Waypoints パネルの「YAML を読み込む」。ブラウザのファイルと、ロボット PC の data/waypoints（service-manager の読み取り専用 API）から、
// 同じ検査（parseWaypointsYaml）を通して一覧を**置き換える**。追記はしない。取り込みは一覧を置き換えるだけで、mission には送らない。
import { requestConfirmation } from "../../control/confirmDialog.ts";
import { listRobotWaypointFiles, readRobotWaypointFile, type RobotWaypointFile } from "../../control/robotWaypointFilesClient.ts";
import { findGoalProblem } from "../../control/waypointArrival.ts";
import { waypointStore } from "../../store/waypointStore.ts";
import { parseWaypointsYaml } from "./waypointYaml.ts";

export type WaypointImportControl = {
  element: HTMLElement;
  dispose: () => void;
};

function describeFile(file: RobotWaypointFile): string {
  return `${file.name}（${String(file.sizeBytes)} バイト、${file.modifiedAt}）`;
}

export function createWaypointImportControl(): WaypointImportControl {
  const element = document.createElement("div");
  let isDisposed = false;

  const fileLabel = document.createElement("label");
  fileLabel.append("YAML ファイルから読み込む ");
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".yaml,.yml,text/yaml";
  fileInput.dataset["role"] = "waypoint-file-input";
  fileLabel.append(fileInput);

  const robotLabel = document.createElement("label");
  robotLabel.append("ロボットの waypoint ");
  const refreshButton = document.createElement("button");
  refreshButton.type = "button";
  refreshButton.textContent = "一覧を読み込む";
  refreshButton.dataset["role"] = "robot-list-refresh";
  const robotSelect = document.createElement("select");
  robotSelect.dataset["role"] = "robot-file-select";
  const robotImportButton = document.createElement("button");
  robotImportButton.type = "button";
  robotImportButton.textContent = "選んだファイルを取り込む";
  robotImportButton.dataset["role"] = "robot-import";
  robotImportButton.disabled = true;
  robotLabel.append(robotSelect);

  const message = document.createElement("p");
  message.setAttribute("role", "status");
  message.dataset["role"] = "waypoint-import-message";
  const robotHint = document.createElement("p");
  robotHint.textContent = "ロボットの一覧は、ロボット PC の lightnav の data/waypoints（gamepad_*.yaml など）です。読むだけで、書き換えません。";
  element.append(fileLabel, robotLabel, refreshButton, robotImportButton, robotHint, message);

  /** 検査して、一覧を置き換える。一覧に点があれば、置き換える前に確認する。送信はしない。 */
  async function importText(sourceName: string, text: string): Promise<void> {
    const result = parseWaypointsYaml(text);
    if (!result.isValid) {
      message.textContent = `取り込めません（${sourceName}）: ${result.reason}`;
      return;
    }
    const incoming = result.points;
    const before = JSON.stringify(waypointStore.get());
    const currentCount = waypointStore.get().length;
    if (currentCount > 0) {
      const isConfirmed = await requestConfirmation({
        title: "waypoint の読み込み",
        lines: [
          `今の一覧の ${String(currentCount)} 点を、${sourceName} の ${String(incoming.length)} 点で置き換えます（追記ではありません）。`,
          "送信はしません。",
        ],
        confirmLabel: "置き換える",
      });
      if (isDisposed) return;
      if (!isConfirmed) {
        message.textContent = `取り込みを取り消しました（${sourceName}）。一覧は変えていません。`;
        return;
      }
      // 確認している間に一覧が変わったときは、確認した内容と違うので取り込まない。
      if (JSON.stringify(waypointStore.get()) !== before) {
        message.textContent = "確認している間に一覧が変わったため、取り込みませんでした。";
        return;
      }
    }
    waypointStore.replaceAll(incoming);
    const sendProblem = findGoalProblem(incoming);
    message.textContent = `${sourceName} の ${String(incoming.length)} 点を取り込みました。送信はしていません。${sendProblem === undefined ? "" : `この一覧は今のままでは送れません: ${sendProblem}`}`;
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    void (async () => {
      let text: string;
      try {
        text = await file.text();
      } catch {
        message.textContent = `${file.name} を読めませんでした。`;
        return;
      } finally {
        fileInput.value = "";
      }
      await importText(file.name, text);
    })();
  });

  refreshButton.addEventListener("click", () => {
    void (async () => {
      const outcome = await listRobotWaypointFiles();
      if (isDisposed) return;
      if (outcome.kind === "error") {
        message.textContent = outcome.message;
        return;
      }
      robotSelect.replaceChildren(...outcome.value.map((file) => {
        const option = document.createElement("option");
        option.value = file.name;
        option.textContent = describeFile(file);
        return option;
      }));
      robotImportButton.disabled = outcome.value.length === 0;
      message.textContent = outcome.value.length === 0 ? "ロボットの data/waypoints に YAML のファイルがありません。" : `ロボットの waypoint のファイル ${String(outcome.value.length)} 件を読み込みました。`;
    })();
  });

  robotImportButton.addEventListener("click", () => {
    const name = robotSelect.value;
    if (name === "") return;
    void (async () => {
      const outcome = await readRobotWaypointFile(name);
      if (isDisposed) return;
      if (outcome.kind === "error") {
        message.textContent = outcome.message;
        return;
      }
      await importText(name, outcome.value);
    })();
  });

  return { element, dispose: () => { isDisposed = true; } };
}
