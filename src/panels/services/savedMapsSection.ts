// 「保存した地図」の区画（lightweight-nav-stack#134）。data/maps/ の一覧を読み、選んだ地図を data/map に入れる（use_map）。
// 一覧はボタンを押したときだけ読む（waypoint の一覧と同じ）。読むのに書き込みの許可は要らない。使うのは書き込みの操作。

import { requestConfirmation } from "../../control/confirmDialog.ts";
import type { WriteGate } from "../../control/writeGate.ts";
import {
  describeSavedMap, describeUseMapAvailability, parseSavedMapList, parseUseMapResponse, type LocalizationRunState, type SavedMap,
} from "./savedMaps.ts";

const headers = { "X-Requested-With": "tsukuchalle-viewer" };
const relocalizeNotice = "読み直したあとは、初期位置を設定し直してください（GNSS を使う設定なら、GNSS で合わせ直すのを待ちます）。";

export type SavedMapsSection = {
  element: HTMLElement;
  /** サービスの状態が変わったとき・書き込みのスイッチが変わったときに呼ぶ。 */
  update: (localization: LocalizationRunState | undefined) => void;
  dispose: () => void;
};

async function readErrorText(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const error = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["error"] : undefined;
    return typeof error === "string" ? error : `HTTP ${String(response.status)}`;
  } catch {
    return `HTTP ${String(response.status)}`;
  }
}

export function createSavedMapsSection(writeGate: WriteGate): SavedMapsSection {
  // サービスの行（section）と分けるため div にする。
  const element = document.createElement("div");
  element.dataset.control = "saved-maps";
  element.className = "saved-maps";
  const heading = document.createElement("h3");
  heading.textContent = "保存した地図";
  const description = document.createElement("p");
  description.textContent = "data/maps/ の地図です。「この地図を使う」は、選んだ地図を data/map（自己位置推定が読む地図）に入れて読み直します。";
  const loadButton = document.createElement("button");
  loadButton.type = "button";
  loadButton.dataset.control = "saved-maps-load";
  loadButton.textContent = "地図の一覧を読み込む";
  const status = document.createElement("p");
  status.dataset.control = "saved-maps-status";
  status.setAttribute("role", "status");
  const unavailable = document.createElement("p");
  unavailable.dataset.control = "use-map-unavailable";
  const list = document.createElement("ul");
  list.className = "saved-maps-list";
  element.append(heading, description, loadButton, status, unavailable, list);

  const state = { disposed: false, loading: false, using: false };
  let maps: SavedMap[] = [];
  let localization: LocalizationRunState | undefined;

  const render = () => {
    loadButton.disabled = state.loading;
    const reason = describeUseMapAvailability(localization);
    unavailable.textContent = maps.length > 0 && reason !== null ? `この地図を使う: ${reason}` : "";
    list.replaceChildren(...maps.map((map) => {
      const item = document.createElement("li");
      item.dataset.control = "saved-map";
      const text = document.createElement("span");
      text.textContent = describeSavedMap(map);
      const useButton = document.createElement("button");
      useButton.type = "button";
      useButton.dataset.control = "use-map";
      useButton.textContent = "この地図を使う";
      useButton.disabled = !writeGate.isEnabled || state.using || reason !== null || !map.hasMapPcd;
      useButton.addEventListener("click", () => { void useMap(map.name); });
      item.append(text, " ", useButton);
      return item;
    }));
  };

  // keepsStatus: 「この地図を使う」の結果を残したまま一覧だけを読み直す。
  const loadMaps = async (keepsStatus = false) => {
    if (state.loading || state.disposed) return;
    state.loading = true; render();
    try {
      const response = await fetch("/api/services/maps", { headers, cache: "no-store" });
      if (!response.ok) { status.textContent = `地図の一覧を読めません: ${await readErrorText(response)}`; return; }
      const parsed = parseSavedMapList(await response.json());
      if (parsed === null) { status.textContent = "地図の一覧を読めません（応答の形が違います。service-manager が古い可能性があります）。"; return; }
      maps = parsed;
      if (maps.length === 0) status.textContent = "保存した地図はありません。";
      else if (!keepsStatus) status.textContent = `${String(maps.length)} 件の地図があります（新しい順）。`;
    } catch {
      status.textContent = "地図の一覧を読めません（service-manager に届きません）。";
    } finally {
      state.loading = false;
      // 読む間に画面が閉じられることがある。
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (!state.disposed) render();
    }
  };

  const useMap = async (name: string) => {
    if (!writeGate.isEnabled || state.using || describeUseMapAvailability(localization) !== null) return;
    const isConfirmed = await requestConfirmation({
      title: "この地図を使う",
      lines: [
        `data/maps/${name}/ を data/map に入れて、自己位置推定で読み直します。`,
        "今の data/map は data/maps/map-<日時>-replaced/ に移します（消しません）。",
        relocalizeNotice,
      ],
      warnings: ["走行中は使わないでください。機体を止めてから実行してください。"],
      confirmLabel: "この地図を使う",
    });
    // 確認の間に変わったものを確かめ直す（画面を閉じた・スイッチ・ほかの使う操作・localization の状態）。最後に断るのは service-manager と lightnav。
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!isConfirmed || state.disposed || state.using) return;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!writeGate.isEnabled) { status.textContent = "書き込みが無効になったので、地図は変えていません。"; return; }
    const reason = describeUseMapAvailability(localization);
    if (reason !== null) { status.textContent = `地図は変えていません。${reason}`; return; }
    state.using = true; render();
    status.textContent = `${name} を data/map に入れています（地図の読み直しを含め、数十秒かかることがあります）。`;
    try {
      const response = await fetch("/api/services/localization/use_map", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      if (!response.ok) { status.textContent = `${name} を使えませんでした: ${await readErrorText(response)}`; return; }
      const result = parseUseMapResponse(await response.json());
      const replaced = result?.replacedDirectory ? ` 今までの地図: ${result.replacedDirectory}` : "";
      status.textContent = `${name} を使います: ${result?.message ?? ""}${replaced} ${relocalizeNotice}`;
    } catch {
      status.textContent = `${name} を使えたか分かりません（service-manager に届きません）。サービスの状態を確認してください。`;
    } finally {
      state.using = false;
      // 待つ間に画面が閉じられることがある。
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (!state.disposed) { render(); void loadMaps(true); }
    }
  };

  loadButton.addEventListener("click", () => { void loadMaps(); });
  render();

  return {
    element,
    update: (next) => { localization = next; render(); },
    dispose: () => { state.disposed = true; },
  };
}
