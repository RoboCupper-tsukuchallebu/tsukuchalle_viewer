// Waypoints パネルの「走り始める点」（FollowWaypoints の start_index。Issue #45）。
// 既定は「自動」（送るときに、ロボットの位置から通過した点を飛ばして決める。決定 4）。番号を選ぶと、その点から走る（1 番目も選べる）。
// 選んだ番号は waypointStore が持ち、一覧を変えても同じ点を指すようについていく。
import { waypointStore } from "../../store/waypointStore.ts";

export type StartWaypointControl = {
  element: HTMLElement;
  dispose: () => void;
};

/** 「自動」の選択肢の value。番号の選択肢（"0" 以上）と重ならない。 */
const automaticValue = "auto";

function optionText(index: number): string {
  return index === 0 ? "1 番目（最初から）" : `${String(index + 1)} 番目（${String(index)} 点を飛ばす）`;
}

export function createStartWaypointControl(): StartWaypointControl {
  const label = document.createElement("label");
  label.append("この番号の点から走る ");
  const select = document.createElement("select");
  select.dataset["role"] = "start-waypoint";
  label.append(select);

  /** 選択肢を作った点の数。ドラッグ中など、点の数が変わらない更新では作り直さない。 */
  let optionCount = -1;
  const render = () => {
    const count = waypointStore.get().length;
    if (count !== optionCount) {
      const automaticOption = Object.assign(document.createElement("option"), { value: automaticValue, textContent: "自動（通過した点を飛ばす）" });
      const numberOptions = Array.from({ length: count }, (_, index) => Object.assign(document.createElement("option"), { value: String(index), textContent: optionText(index) }));
      select.replaceChildren(automaticOption, ...numberOptions);
      optionCount = count;
    }
    select.disabled = count === 0;
    select.value = waypointStore.isStartChosen() ? String(waypointStore.startIndex()) : automaticValue;
  };
  select.addEventListener("change", () => {
    if (select.value === automaticValue) {
      waypointStore.clearStartChoice();
    } else {
      waypointStore.setStartIndex(Number(select.value));
    }
    render();
  });
  const stopListening = waypointStore.subscribe(render);
  render();
  return { element: label, dispose: stopListening };
}
