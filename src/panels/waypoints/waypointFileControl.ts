// Waypoints パネルの「YAML を保存」。今の一覧を send_waypoints と同じ形の YAML にして、ブラウザからダウンロードする。
// ロボットには何も送らず、一覧も変えない。
import { waypointStore } from "../../store/waypointStore.ts";
import { formatWaypointsYaml, waypointFileName } from "./waypointYaml.ts";

const yamlMediaType = "text/yaml;charset=utf-8";
/** click の直後に revoke すると、Safari や Firefox でダウンロードが取り消されることがある。ブラウザが読み始めるまで待つ。 */
const revokeDelayMs = 30_000;

export type WaypointFileControl = {
  element: HTMLElement;
  dispose: () => void;
};

function downloadTextFile(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: yamlMediaType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => { URL.revokeObjectURL(url); }, revokeDelayMs);
}

export function createWaypointFileControl(): WaypointFileControl {
  const element = document.createElement("div");
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.textContent = "YAML を保存";
  saveButton.dataset["role"] = "waypoint-save";
  saveButton.title = "今の一覧を send_waypoints と同じ形の YAML ファイルとしてダウンロードします（ロボットには送りません）。";
  const message = document.createElement("p");
  message.setAttribute("role", "status");
  message.dataset["role"] = "waypoint-file-message";
  element.append(saveButton, message);

  const render = () => { saveButton.disabled = waypointStore.get().length === 0; };
  saveButton.addEventListener("click", () => {
    try {
      const points = waypointStore.get();
      downloadTextFile(waypointFileName(new Date()), formatWaypointsYaml(points));
      message.textContent = `${points.length} 点を YAML に保存しました（ダウンロード）。ロボットには送っていません。`;
    } catch (error) {
      message.textContent = `保存できませんでした: ${error instanceof Error ? error.message : String(error)}`;
    }
  });
  const stopListening = waypointStore.subscribe(() => {
    message.textContent = "";
    render();
  });
  render();
  return { element, dispose: stopListening };
}
