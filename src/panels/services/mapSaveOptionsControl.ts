// 地図作成を止める前の保存の「名前」と「上書きする」（lightweight-nav-stack#134）。
// サービスの一覧は状態が変わるたびに描き直すので、欄は 1 度だけ作り、描き直すたびに同じ要素を行に入れる（入れた値を失わない）。

import { defaultSaveMapOptions, type SaveMapOptions } from "./saveMap.ts";

export type MapSaveOptionsControl = {
  element: HTMLElement;
  read: () => SaveMapOptions;
  reset: () => void;
};

export function createMapSaveOptionsControl(): MapSaveOptionsControl {
  const element = document.createElement("div");
  element.dataset.control = "map-save-options";
  element.className = "map-save-options";

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.dataset.control = "map-save-name";
  nameInput.maxLength = 64;
  nameInput.autocomplete = "off";
  nameInput.spellcheck = false;
  nameInput.placeholder = "空なら map-<日時>";
  const nameLabel = document.createElement("label");
  nameLabel.append("名前（英数字・-・_） ", nameInput);

  const overwriteCheckbox = document.createElement("input");
  overwriteCheckbox.type = "checkbox";
  overwriteCheckbox.dataset.control = "map-save-overwrite";
  const overwriteLabel = document.createElement("label");
  overwriteLabel.append(overwriteCheckbox, " 上書きする（data/map を置き換える。今の地図は data/maps に退避）");

  // 上書きは data/map に書くので、名前は使わない（lightnav も名前つきの上書きを断る）。
  const syncNameState = () => { nameInput.disabled = overwriteCheckbox.checked; };
  overwriteCheckbox.addEventListener("change", syncNameState);
  element.append(nameLabel, overwriteLabel);

  return {
    element,
    read: () => overwriteCheckbox.checked ? { name: "", overwrite: true } : { name: nameInput.value, overwrite: false },
    reset: () => {
      nameInput.value = defaultSaveMapOptions.name;
      overwriteCheckbox.checked = defaultSaveMapOptions.overwrite;
      syncNameState();
    },
  };
}
