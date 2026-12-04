// Waypoints パネルの「読み込み方」（置き換え・後ろに足す・前に足す。Issue #45）。YAML の読み込みとゲームパッドの取り込みで共有する。
// 既定は置き換え（今まで通り）。パネルを開き直すと置き換えに戻る（覚えない）。
import { importModeLabels, importModes, type ImportMode } from "./waypointMerge.ts";

export type ImportModeControl = {
  element: HTMLElement;
  mode: () => ImportMode;
};

function isImportMode(value: string): value is ImportMode {
  return (importModes as readonly string[]).includes(value);
}

export function createImportModeControl(): ImportModeControl {
  const label = document.createElement("label");
  label.append("読み込み方 ");
  const select = document.createElement("select");
  select.dataset["role"] = "import-mode";
  select.append(...importModes.map((mode) => Object.assign(document.createElement("option"), { value: mode, textContent: importModeLabels[mode] })));
  select.value = "replace";
  label.append(select);
  return {
    element: label,
    mode: () => isImportMode(select.value) ? select.value : "replace",
  };
}
