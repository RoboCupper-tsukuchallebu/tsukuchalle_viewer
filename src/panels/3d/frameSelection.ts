import { frameNames, storageKeys } from "../../config.ts";
import { readStoredText, writeStoredText } from "../../layout/safeStorage.ts";
import { chooseDisplayFrame } from "./frameTransform.ts";
import type { TransformTree } from "./transformTree.ts";

export function createFrameSelection(
  select: HTMLSelectElement,
  transformTree: TransformTree,
  onChange: () => void,
  /** 真の間は表示フレームを map に固定する（初期位置の設定モード。map への TF が無くても地図を map のまま見るため）。 */
  isMapFrameForced: () => boolean = () => false,
) {
  let preferredFrame = readStoredText(storageKeys.selected3dFrame) ?? frameNames.map;
  let selectedFrame: string = frameNames.map;
  let previousFrames = "";
  select.onchange = () => {
    if (isMapFrameForced()) {
      select.value = frameNames.map;
      return;
    }
    preferredFrame = select.value;
    selectedFrame = preferredFrame;
    writeStoredText(storageKeys.selected3dFrame, preferredFrame);
    onChange();
  };
  return {
    get selectedFrame() {
      return selectedFrame;
    },
    update() {
      const isForced = isMapFrameForced();
      const treeFrames = transformTree.frames();
      const frames = (isForced && !treeFrames.includes(frameNames.map) ? [...treeFrames, frameNames.map] : treeFrames).sort();
      select.disabled = isForced;
      if (frames.length === 0) {
        return;
      }
      selectedFrame = isForced ? frameNames.map : chooseDisplayFrame(frames, preferredFrame);
      const frameList = JSON.stringify(frames);
      if (frameList !== previousFrames) {
        const options = frames.map((frame) => {
          const option = document.createElement("option");
          option.value = frame;
          option.textContent = frame;
          return option;
        });
        select.replaceChildren(...options);
        previousFrames = frameList;
      }
      select.value = selectedFrame;
      onChange();
    },
  };
}
