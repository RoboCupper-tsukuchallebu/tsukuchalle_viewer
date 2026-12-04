import { isInitialPoseMode, isTopDownView, onInitialPoseModeChange, onTopDownViewChange, setTopDownView } from "./viewApi.ts";

export const topDownButtonTexts = { off: "上から見る（2D）", on: "3D に戻す" } as const;

/**
 * 上から見る表示の切り替えボタンと、初期位置のモードとの連動。
 * モードに入ったら上から見る表示にし、モードを出たら、モードが切り替えたときだけ元に戻す（手で切り替えたらその選択を残す）。
 */
export function bindTopDownToggle(button: HTMLButtonElement, applyView: (isTopDown: boolean) => void): () => void {
  let isSwitchedByInitialPose = false;
  const render = (isActive: boolean) => {
    button.textContent = isActive ? topDownButtonTexts.on : topDownButtonTexts.off;
    button.setAttribute("aria-pressed", String(isActive));
    applyView(isActive);
  };
  const onClick = () => {
    isSwitchedByInitialPose = false;
    setTopDownView(!isTopDownView());
  };
  const releaseMode = onInitialPoseModeChange((isActive) => {
    if (isActive && !isTopDownView()) {
      isSwitchedByInitialPose = true;
      setTopDownView(true);
    } else if (!isActive && isSwitchedByInitialPose) {
      isSwitchedByInitialPose = false;
      setTopDownView(false);
    }
  });
  const releaseView = onTopDownViewChange(render);
  button.addEventListener("click", onClick);
  if (isInitialPoseMode() && !isTopDownView()) {
    isSwitchedByInitialPose = true;
    setTopDownView(true);
  }
  render(isTopDownView());
  return () => {
    button.removeEventListener("click", onClick);
    releaseMode();
    releaseView();
  };
}
