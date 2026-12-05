import { cloudTopicChoices, pointCloudLimits, storageKeys, topicNames } from "../../config.ts";
import { createPointSizeInput } from "./pointSize.ts";

/** 候補の一覧（datalist）の id をフォームごとに別にする。 */
let topicListCount = 0;

/** 選んだトピックが bridge に出ていない（advertise されていない）ときに、欄のそばに出す一言。 */
export const missingTopicHintText = "このトピックは今出ていません。間引くノードが止まっていれば、一覧から元のトピックを選んでください。";

export function clampMaximumPoints(text: string, fallback: number, upperBound: number): number {
  const value = Number(text);
  if (!text.trim() || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(upperBound, Math.floor(value)));
}

export function createControlsForm() {
  const root = document.createElement("div");
  root.className = "view-3d-controls";
  const label = (text: string, input: HTMLElement) => {
    const element = document.createElement("label");
    element.append(text, input);
    root.append(element);
  };
  const frame = document.createElement("select");
  const initial = document.createElement("option");
  initial.textContent = "map";
  frame.append(initial);
  label("表示フレーム ", frame);
  // 上から見る表示（正射影）。初期位置の設定や waypoint の配置で、場所と向きを決めやすくする（Issue #48）。
  const topDownButton = document.createElement("button");
  topDownButton.type = "button";
  topDownButton.dataset.control = "top-down-view";
  root.append(topDownButton);
  const numberInput = (text: string, value: number) => {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = String(pointCloudLimits.savedMapMaximumPoints);
    input.value = String(value);
    label(text, input);
    return input;
  };
  const limit = numberInput("点数の上限 ", pointCloudLimits.defaultMaximumPoints);
  const mapLimit = numberInput("地図の点数の上限 ", pointCloudLimits.savedMapMaximumPoints);
  const pointSize = createPointSizeInput(storageKeys.pointSize);
  label("点群の点の大きさ (m) ", pointSize);
  const mapPointSize = createPointSizeInput(storageKeys.mapPointSize);
  label("地図の点の大きさ (m) ", mapPointSize);
  // 地図ファイル（lightnav の map.pcd・trajectory.csv）の全表示と走行軌跡（Issue #53）。どちらも既定はオフで、押したときだけ読み込む。
  const fullMapSource = document.createElement("select");
  fullMapSource.dataset.control = "full-map-source";
  fullMapSource.append(Object.assign(document.createElement("option"), { value: "", textContent: "現在の地図（data/map）" }));
  label("地図ファイルの元 ", fullMapSource);
  const fullMap = document.createElement("input");
  fullMap.type = "checkbox";
  fullMap.dataset.control = "full-map";
  label("地図ファイルを全部表示 ", fullMap);
  const fullTrajectory = document.createElement("input");
  fullTrajectory.type = "checkbox";
  fullTrajectory.dataset.control = "full-trajectory";
  label("走行軌跡を重ねる（trajectory.csv） ", fullTrajectory);
  const fullMapStatus = document.createElement("span");
  fullMapStatus.dataset.control = "full-map-status";
  fullMapStatus.setAttribute("role", "status");
  fullMapStatus.hidden = true;
  root.append(fullMapStatus);
  const velodyne = document.createElement("input");
  velodyne.type = "checkbox";
  label("velodyne を表示 ", velodyne);
  const navigationDebug = document.createElement("input");
  navigationDebug.type = "checkbox";
  navigationDebug.checked = true;
  label("走行デバッグを表示 ", navigationDebug);
  const gamepadWaypoints = document.createElement("input");
  gamepadWaypoints.type = "checkbox";
  gamepadWaypoints.checked = true;
  label("ゲームパッドの waypoint を表示 ", gamepadWaypoints);
  const obstacle = document.createElement("input");
  obstacle.type = "checkbox";
  obstacle.checked = true;
  label("障害物を表示 ", obstacle);
  const unknownCells = document.createElement("input");
  unknownCells.type = "checkbox";
  unknownCells.checked = true;
  label("不明セルを表示 ", unknownCells);
  const zoneDefinitions: [string, number][] = [
    ["stop 前方 (m) ", 1.0],
    ["stop 幅 (m) ", 0.8],
    ["slow 前方 (m) ", 2.5],
    ["slow 幅 (m) ", 1.2],
  ];
  const zoneDimensions = zoneDefinitions.map(([text, value]) => {
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0.01";
    input.step = "0.1";
    input.value = String(value);
    label(text, input);
    return input;
  });
  const zoneSource = document.createElement("span");
  zoneSource.hidden = true;
  zoneSource.setAttribute("role", "status");
  const zoneWarning = document.createElement("span");
  zoneWarning.setAttribute("role", "alert");
  const obstacleStatus = document.createElement("span");
  obstacleStatus.hidden = true;
  const warning = document.createElement("span");
  warning.textContent = "元の velodyne は約 1.5 MB × 10 Hz。細い回線では遅れることがあります。";
  warning.dataset.control = "velodyne-bandwidth-warning";
  warning.hidden = true;
  const navigationDebugText = document.createElement("div");
  navigationDebugText.className = "navigation-debug-text";
  navigationDebugText.hidden = true;
  root.append(warning, obstacleStatus, zoneSource, zoneWarning, navigationDebugText);
  const topicInput = (text: string, value: string) => {
    const input = document.createElement("input");
    input.value = value;
    label(text, input);
    return input;
  };
  /** 先頭を既定にし、ほかの候補も一覧から選べる欄（自由に入力もできる）。欄の後ろに、トピックが出ていないときの一言を置く。 */
  const topicChoiceInput = (text: string, choices: readonly string[]) => {
    const input = topicInput(text, choices[0] ?? "");
    const list = document.createElement("datalist");
    topicListCount += 1;
    list.id = `view-3d-topic-choices-${topicListCount}`;
    list.append(...choices.map((choice) => Object.assign(document.createElement("option"), { value: choice })));
    const missingHint = document.createElement("span");
    missingHint.className = "view-3d-topic-missing";
    missingHint.setAttribute("role", "status");
    missingHint.textContent = missingTopicHintText;
    missingHint.hidden = true;
    root.append(missingHint, list);
    input.setAttribute("list", list.id);
    return { input, missingHint };
  };
  const pointCloud = topicChoiceInput("点群 ", cloudTopicChoices.pointCloud);
  const pointCloudInput = pointCloud.input;
  const velodyneTopic = topicChoiceInput("velodyne のトピック ", cloudTopicChoices.velodyne);
  const velodyneInput = velodyneTopic.input;
  const updateWarning = () => {
    warning.hidden = !(velodyne.checked && velodyneInput.value === topicNames.velodynePoints);
  };
  velodyne.addEventListener("change", updateWarning);
  velodyneInput.addEventListener("change", updateWarning);
  const savedMap = topicChoiceInput("保存地図 ", cloudTopicChoices.savedMap);
  const mapInput = savedMap.input;
  const trajectoryInput = topicInput("軌跡 ", topicNames.savedTrajectory);
  const missingTopicHints = { pointCloud: pointCloud.missingHint, velodyne: velodyneTopic.missingHint, savedMap: savedMap.missingHint };
  return { root, frame, topDownButton, fullMapSource, fullMap, fullTrajectory, fullMapStatus, limit, mapLimit, pointSize, mapPointSize, velodyne, navigationDebug, navigationDebugText, gamepadWaypoints, obstacle, unknownCells, zoneDimensions, obstacleStatus, zoneSource, zoneWarning, pointCloudInput, velodyneInput, mapInput, trajectoryInput, missingTopicHints };
}

export type ControlsForm = ReturnType<typeof createControlsForm>;
