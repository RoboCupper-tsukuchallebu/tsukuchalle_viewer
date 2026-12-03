import { requestConfirmation } from "../../control/confirmDialog.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import {
  defaultLocalizationSelection, describeRunningLocalization, isLocalizationModeId, isLocalizationParamsId,
  localizationModeOptions, localizationParamsOptions, findModeLabel, findParamsLabel, mapSaveNotice,
  type LocalizationSelection,
} from "./localizationOptions.ts";
import { createMapSaveOptionsControl } from "./mapSaveOptionsControl.ts";
import {
  defaultSaveMapOptions, describeInvalidSavedMapName, describeSaveMapDestination, describeSaveMapOutcome, describeSaveMapRow, findSaveMapStatus,
  isDefaultSaveMapOptions, parseSaveMapStatus, saveMapFlowNotice, saveMapMaxConsecutivePollFailures, saveMapPollIntervalMilliseconds,
  saveMapRequirementNotice, saveMapStopLabel, saveMapTimeoutWarning, saveMapWaitNotice, type SaveMapOptions, type SaveMapStatus,
} from "./saveMap.ts";
import { readErrorText } from "./readErrorText.ts";
import { createSavedMapsSection } from "./savedMapsSection.ts";
import "./services.css";

// mode と params は localization だけに付く。動いていなければ null。
type Service = { id: string; running: boolean; started_at: string | null; image_tag: string | null; mode?: string | null; params?: string | null; save_map?: unknown };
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

function buildConfirmationLines(
  service: Service, action: "start" | "stop", verb: string, selection: LocalizationSelection, saveOptions: SaveMapOptions,
): string[] {
  const lines = [`${labels[service.id] ?? service.id}を${verb}します。`];
  if (service.id === "drive" && action === "start") lines.push("モーターはゲームパッドの Start まで動かない");
  if (service.id === "bag_record" && action === "stop") lines.push("記録を終了し、保存が完了するまで待ちます。");
  if (service.id === localizationId && action === "start") {
    lines.push(`モード: ${findModeLabel(selection.mode) ?? selection.mode}`, `設定: ${findParamsLabel(selection.params) ?? selection.params}`);
    if (selection.mode === "mapping") lines.push(mapSaveNotice);
  }
  if (isMappingStop(service, action)) {
    // 保存が済んでいれば、もう一度は求めない（止めたときの保存は、済んだ地図を上書きしない）。
    lines.push(...(isLoopClosureSaveDone(service)
      ? ["保存は済んでいます。"]
      : [describeSaveMapDestination(saveOptions), "地図の保存が終わるまで待ちます。", saveMapFlowNotice, saveMapRequirementNotice, saveMapWaitNotice]));
  }
  return lines;
}

function isMappingStop(service: Service, action: "start" | "stop"): boolean {
  return service.id === localizationId && action === "stop" && service.mode === "mapping";
}

function isLoopClosureSaveDone(service: Service): boolean {
  return parseSaveMapStatus(service.save_map)?.state === "succeeded";
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, milliseconds); });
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
  // 地図作成の保存の名前と上書き。描き直しても入れた値を失わないよう、1 度だけ作る。
  const mapSaveOptions = createMapSaveOptionsControl();
  const savedMapsSection = createSavedMapsSection(context.writeGate);
  container.append(title, message, list, savedMapsSection.element);
  // busy は短い要求の間だけ全体を塞ぐ。savingMapStop は、地図の保存を待つ（分の単位の）間に localization の行だけを塞ぐ。
  const state = { disposed: false, busy: false, polling: false, savingMapStop: false };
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
    notice.dataset.control = "map-save-notice";
    notice.textContent = `地図作成: ${mapSaveNotice}`;
    return notice;
  };
  const isWriteStillAllowed = () => context.writeGate.isEnabled && !state.disposed;
  // 保存が終わるまで 2 秒ごとに状態を読む。画面を閉じた・状態を続けて取れないときは null（止めない）。
  const waitForSaveMap = async (): Promise<SaveMapStatus | null> => {
    let failures = 0;
    while (!state.disposed) {
      await sleep(saveMapPollIntervalMilliseconds);
      try {
        const response = await fetch("/api/services", { headers, cache: "no-store" });
        if (!response.ok) throw new Error();
        const status = findSaveMapStatus(await response.json(), localizationId);
        if (status === null) throw new Error();
        failures = 0;
        // 待つ間に localization が外から止まると idle に戻る。結果ではないので、止めずに知らせる。
        if (status.state === "idle") return null;
        // 進行は、定期の更新が localization の行に出す。ここでは message を書かない（ほかのサービスの結果を上書きするため）。
        if (status.state !== "running") return status;
      } catch {
        failures += 1;
        if (failures >= saveMapMaxConsecutivePollFailures) return null;
      }
    }
    return null;
  };
  // 保存の待ちは、localization の行だけを塞ぐ。ほかのサービスの操作と定期の更新は続ける。
  const runSaveMapStep = async (saveOptions: SaveMapOptions): Promise<{ summary: string; isWithoutLoopClosure: boolean } | null> => {
    state.savingMapStop = true; render();
    try {
      const outcome = await saveMapBeforeStop(saveOptions);
      // 失敗のときの 2 つ目の確認のあとにも、スイッチを確かめ直す。
      if (outcome !== null && !isWriteStillAllowed()) { message.textContent = `${outcome.summary}書き込みが無効になったので、停止していません。`; return null; }
      return outcome;
    } catch { message.textContent = "地図の保存の要求に失敗しました。状態を確認してください。停止はしていません。"; return null; }
    finally { state.savingMapStop = false; render(); void refresh(); }
  };
  // 止める前の保存。止めてよければ、画面に出す結果の文と、ループなしで止めるか（失敗のあとにそう選んだとき）を返す。止めないなら null。
  const saveMapBeforeStop = async (saveOptions: SaveMapOptions): Promise<{ summary: string; isWithoutLoopClosure: boolean } | null> => {
    message.textContent = "地図の保存を始めます。";
    const start = await fetch(`/api/services/${localizationId}/save_map`, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(saveOptions),
    });
    // 同じ名前の地図があるときなど、service-manager は保存を始める前に 409 で断る。その理由を出す。
    if (!start.ok) { message.textContent = `地図の保存を始められません: ${await readErrorText(start)}。停止はしていません。`; return null; }
    message.textContent = "地図の保存を始めました。進行は localization の行に出ます。";
    await refresh();
    const status = await waitForSaveMap();
    if (status === null) { message.textContent = "保存の状態を取得できません（localization が止まった可能性があります）。停止はしていません。サービスの状態を確認してください。"; return null; }
    const outcome = describeSaveMapOutcome(status);
    // 待つ間（分の単位）にスイッチが切られたら、そのあとの確認も停止も出さない。
    if (!isWriteStillAllowed()) { message.textContent = `${outcome} 書き込みが無効になったので、停止していません。`; return null; }
    if (status.state === "succeeded") return { summary: `${outcome} `, isWithoutLoopClosure: false };
    // 止めたときの保存は、日時の名前で別に保存する（lightnav の既定）。選んだ名前・上書きは使われない。
    const optionsNotice = isDefaultSaveMapOptions(saveOptions) ? [] : ["ループなしで止めると、名前と「上書きする」は使われず、data/maps/map-<日時>/ に別に保存します。"];
    const isStopAnyway = await requestConfirmation({
      title: "地図の保存に失敗", lines: [outcome, "止めると、ループ閉じ込みなしの保存になります。止めますか。", ...optionsNotice],
      confirmLabel: "ループなしで止める", cancelLabel: "止めない",
      ...(status.timedOut ? { warnings: [saveMapTimeoutWarning] } : {}),
    });
    if (!isStopAnyway || state.disposed) { message.textContent = `${outcome} 停止はしていません。地図作成は続いています。`; return null; }
    return { summary: `${outcome} `, isWithoutLoopClosure: true };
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
      const saveMapStatus = service.id === localizationId ? parseSaveMapStatus(service.save_map) : null;
      // 保存の途中で止めると、ループ閉じ込みの地図が残らない（サーバも 409 で断る）。
      button.disabled = !context.writeGate.isEnabled || state.busy || (service.running && saveMapStatus?.state === "running") || (service.id === localizationId && state.savingMapStop);
      button.addEventListener("click", () => { void (async () => {
        if (!context.writeGate.isEnabled || state.busy) return;
        // 確認画面を開いている間に選択が変わっても、確認した内容をそのまま送る。
        const confirmedSelection = localizationSelection;
        const asksSaveMap = isMappingStop(service, action) && !isLoopClosureSaveDone(service);
        const saveOptions = asksSaveMap ? mapSaveOptions.read() : defaultSaveMapOptions;
        const invalidName = describeInvalidSavedMapName(saveOptions.name);
        if (invalidName !== null) { message.textContent = `地図の名前が使えません。${invalidName}`; return; }
        const confirmed = await requestConfirmation({
          title: `${labels[service.id] ?? service.id}を${verb}`, lines: buildConfirmationLines(service, action, verb, confirmedSelection, saveOptions),
          confirmLabel: asksSaveMap ? saveMapStopLabel : verb,
        });
        // 状態は確認画面を開いている間にも変わる。
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!confirmed || !context.writeGate.isEnabled || state.disposed || state.busy || (asksSaveMap && state.savingMapStop)) return;
        // 地図作成の停止は、保存を必ず先に挟む（サーバも、保存が成功するまで 409 で断る）。
        let savedSummary = "";
        let isWithoutLoopClosure = false;
        if (asksSaveMap) {
          const outcome = await runSaveMapStep(saveOptions);
          if (outcome === null) return;
          ({ summary: savedSummary, isWithoutLoopClosure } = outcome);
        }
        // 保存を待つ間に、ほかの操作が全体を塞いでいることがある。
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (state.busy) { message.textContent = `${savedSummary}ほかの操作の途中なので、まだ${verb}していません。もう一度${verb}を押してください。`; return; }
        state.busy = true; render();
        try {
          const sendsSelection = service.id === localizationId && action === "start";
          const jsonHeaders = { ...headers, "Content-Type": "application/json" };
          const response = await fetch(`/api/services/${service.id}/${action}`, sendsSelection
            ? { method: "POST", headers: jsonHeaders, body: JSON.stringify(confirmedSelection) }
            : isWithoutLoopClosure ? { method: "POST", headers: jsonHeaders, body: JSON.stringify({ without_loop_closure: true }) } : { method: "POST", headers });
          // 409 は、起動中の localization を止めずに起動を求めたとき、または止めるときに保存が済んでいないとき。
          if (response.status === 409) {
            message.textContent = action === "start"
              ? `${verb}できません。${labels[service.id] ?? service.id}が稼働中です。先に停止してください。`
              : `${verb}できません。地図の保存が成功していません。もう一度停止を押すと、保存からやり直します。`;
            return;
          }
          if (!response.ok) throw new Error();
          if (isMappingStop(service, action)) mapSaveOptions.reset();
          message.textContent = `${savedSummary}${verb}しました。`;
        } catch { message.textContent = `${verb}に失敗しました。状態を確認してください。`; }
        finally { state.busy = false; render(); await refresh(); }
      })(); });
      row.append(text);
      const saveMapRowText = service.running ? describeSaveMapRow(saveMapStatus) : null;
      if (saveMapRowText !== null) {
        const saveMapRow = document.createElement("p");
        saveMapRow.dataset.control = "save-map-status";
        saveMapRow.textContent = saveMapRowText;
        row.append(saveMapRow);
      }
      if (service.id === localizationId && !service.running) row.append(createLocalizationControls());
      if (isMappingStop(service, "stop") && service.running && !isLoopClosureSaveDone(service)) row.append(mapSaveOptions.element);
      const overwriteNotice = createMapOverwriteNotice(service);
      if (overwriteNotice) row.append(overwriteNotice);
      row.append(button); list.append(row);
    }
    savedMapsSection.update(services.find((service) => service.id === localizationId));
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
  return () => { state.disposed = true; savedMapsSection.dispose(); clearInterval(timer); unsubscribe(); };
}
