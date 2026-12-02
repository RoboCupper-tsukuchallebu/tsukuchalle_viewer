import { requestConfirmation } from "../../control/confirmDialog.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import {
  defaultLocalizationSelection, describeRunningLocalization, isLocalizationModeId, isLocalizationParamsId,
  localizationModeOptions, localizationParamsOptions, findModeLabel, findParamsLabel, mapOverwriteNotice,
  type LocalizationSelection,
} from "./localizationOptions.ts";
import "./services.css";

// mode と params は localization だけに付く。動いていなければ null。
type Service = { id: string; running: boolean; started_at: string | null; image_tag: string | null; mode?: string | null; params?: string | null };
const localizationId = "localization";
const labels: Record<string, string> = {
  drive: "drive", teleop: "teleop", joy: "joy", mux: "mux", nav: "nav", [localizationId]: "localization", bag_record: "rosbag 記録",
};
const headers = { "X-Requested-With": "tsukuchalle-viewer" };

function describeService(service: Service): string {
  const state = service.running ? "稼働中" : "停止中";
  const runningSelection = service.id === localizationId && service.running ? ` / ${describeRunningLocalization(service.mode, service.params)}` : "";
  return `${labels[service.id] ?? service.id}: ${state}${runningSelection} / 起動時刻: ${service.started_at ?? "—"} / イメージ: ${service.image_tag ?? "—"}`;
}

function buildConfirmationLines(service: Service, action: "start" | "stop", verb: string, selection: LocalizationSelection): string[] {
  const lines = [`${labels[service.id] ?? service.id}を${verb}します。`];
  if (service.id === "drive" && action === "start") lines.push("モーターはゲームパッドの Start まで動かない");
  if (service.id === "bag_record" && action === "stop") lines.push("記録を終了し、保存が完了するまで待ちます。");
  if (service.id === localizationId && action === "start") {
    lines.push(`モード: ${findModeLabel(selection.mode) ?? selection.mode}`, `設定: ${findParamsLabel(selection.params) ?? selection.params}`);
    if (selection.mode === "mapping") lines.push(mapOverwriteNotice);
  }
  if (service.id === localizationId && action === "stop" && service.mode === "mapping") lines.push(mapOverwriteNotice, "地図の保存が終わるまで待ちます。");
  return lines;
}

function createSelect(labelText: string, options: readonly { id: string; label: string }[], selectedId: string, onChange: (identifier: string) => void): HTMLLabelElement {
  const label = document.createElement("label");
  const select = document.createElement("select");
  for (const option of options) {
    const element = document.createElement("option");
    element.value = option.id;
    element.textContent = option.label;
    select.append(element);
  }
  select.value = selectedId;
  select.addEventListener("change", () => { onChange(select.value); });
  label.append(`${labelText} `, select);
  return label;
}

export function mountPanel(container: HTMLElement, context: PanelContext): () => void {
  const title = document.createElement("h2");
  title.textContent = "サービス";
  const message = document.createElement("p");
  message.setAttribute("role", "status");
  const list = document.createElement("div");
  container.append(title, message, list);
  const state = { disposed: false, busy: false, polling: false };
  let services: Service[] = [];
  let lastServicesJson = "";
  let localizationSelection: LocalizationSelection = defaultLocalizationSelection;
  const createLocalizationControls = (): HTMLElement => {
    const controls = document.createElement("div");
    controls.dataset.control = "localization-options";
    controls.className = "localization-options";
    controls.append(
      createSelect("モード", localizationModeOptions, localizationSelection.mode, (identifier) => {
        if (isLocalizationModeId(identifier)) localizationSelection = { ...localizationSelection, mode: identifier };
        render();
      }),
      createSelect("設定", localizationParamsOptions, localizationSelection.params, (identifier) => {
        if (isLocalizationParamsId(identifier)) localizationSelection = { ...localizationSelection, params: identifier };
        render();
      }),
    );
    return controls;
  };
  const createMapOverwriteNotice = (service: Service): HTMLElement | null => {
    const isMapping = service.running ? service.mode === "mapping" : localizationSelection.mode === "mapping";
    if (service.id !== localizationId || !isMapping) return null;
    const notice = document.createElement("p");
    notice.dataset.control = "map-overwrite-notice";
    notice.textContent = `地図作成: ${mapOverwriteNotice}`;
    return notice;
  };
  const render = () => {
    list.replaceChildren();
    for (const service of services) {
      const row = document.createElement("section");
      const text = document.createElement("p");
      text.textContent = describeService(service);
      const button = document.createElement("button");
      const action = service.running ? "stop" : "start";
      const verb = service.running ? "停止" : "起動";
      button.type = "button";
      button.textContent = verb;
      button.disabled = !context.writeGate.isEnabled || state.busy;
      button.addEventListener("click", () => { void (async () => {
        if (!context.writeGate.isEnabled || state.busy) return;
        // 確認画面を開いている間に選択が変わっても、確認した内容をそのまま送る。
        const confirmedSelection = localizationSelection;
        const confirmed = await requestConfirmation({ title: `${labels[service.id] ?? service.id}を${verb}`, lines: buildConfirmationLines(service, action, verb, confirmedSelection), confirmLabel: verb });
        // 状態は確認画面を開いている間にも変わる。
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!confirmed || !context.writeGate.isEnabled || state.disposed || state.busy) return;
        state.busy = true; render();
        try {
          const sendsSelection = service.id === localizationId && action === "start";
          const response = await fetch(`/api/services/${service.id}/${action}`, sendsSelection
            ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(confirmedSelection) }
            : { method: "POST", headers });
          // 409 は、起動中の localization を止めずに起動を求めたとき。選択は変えずに、止めてからやり直せるようにする。
          if (response.status === 409) { message.textContent = `${verb}できません。${labels[service.id] ?? service.id}が稼働中です。先に停止してください。`; return; }
          if (!response.ok) throw new Error();
          message.textContent = `${verb}しました。`;
        } catch { message.textContent = `${verb}に失敗しました。状態を確認してください。`; }
        finally { state.busy = false; render(); await refresh(); }
      })(); });
      row.append(text);
      if (service.id === localizationId && !service.running) row.append(createLocalizationControls());
      const overwriteNotice = createMapOverwriteNotice(service);
      if (overwriteNotice) row.append(overwriteNotice);
      row.append(button); list.append(row);
    }
  };
  const refresh = async () => {
    if (state.disposed || document.hidden || state.busy || state.polling) return;
    state.polling = true;
    try {
      const response = await fetch("/api/services", { headers, cache: "no-store" });
      if (!response.ok) throw new Error();
      const data: unknown = await response.json();
      if (!Array.isArray(data)) throw new Error();
      // 2 秒ごとの描き直しで、開いている選択欄を閉じないように、変わったときだけ描く。
      const dataJson = JSON.stringify(data);
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (!state.disposed && dataJson !== lastServicesJson) { lastServicesJson = dataJson; services = data as Service[]; render(); }
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    } catch { if (!state.disposed) message.textContent = "サービスの状態を取得できません。"; }
    finally { state.polling = false; }
  };
  const unsubscribe = context.writeGate.subscribe(render);
  const timer = window.setInterval(() => { void refresh(); }, 2000);
  void refresh();
  return () => { state.disposed = true; clearInterval(timer); unsubscribe(); };
}
