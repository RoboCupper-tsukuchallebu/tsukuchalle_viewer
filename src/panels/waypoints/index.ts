import { ArrowHelper, BufferGeometry, Float32BufferAttribute, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, SphereGeometry, Sprite, Vector3 } from "three";
import { actionRoot, createGoal, MissionClient, record, type Waypoint } from "../../control/missionClient.ts";
import { createManualResumeControl } from "../../control/manualResume.ts";
import { missionResultText, missionFeedbackText, missionStatusText } from "../../control/missionResultText.ts";
import type { MountPanel, PanelContext } from "../../layout/panelContext.ts";
import { waypointStore } from "../../store/waypointStore.ts";
import { createGamepadImportControl } from "./gamepadImportControl.ts";
import { createImportModeControl } from "./importModeControl.ts";
import { chooseAutomaticStart } from "./automaticStart.ts";
import { confirmMissionSend, type StartDecision } from "./missionConfirmation.ts";
import { createStartWaypointControl } from "./startWaypointControl.ts";
import {
  arrivalAction, arrivalActionLabels, behaviorKey, behaviorOf, findGoalProblem, findUnsupportedFeature, findWaypointProblem,
  maximumWaitSeconds, selectableArrivalActions,
} from "../../control/waypointArrival.ts";
import { createNumberSprite, disposeNumberSprite } from "../3d/numberSprite.ts";
import { addOverlay, getRobotPoseInMap, onGroundClick, onGroundClickRejected, registerDragHandles } from "../3d/viewApi.ts";
import { createWaypointFileControl } from "./waypointFileControl.ts";
import { createWaypointImportControl } from "./waypointImportControl.ts";
import { canInsertAfter, placeWaypointFromClick } from "./waypointInsertion.ts";

const markerRadius = 0.2;
const markerColor = 0xffaa00;
/** 点の番号の色。ゲームパッドの点の番号（黄緑）と見分けられるよう、この一覧の点と同じ橙にする。 */
export const waypointNumberColor = markerColor;
/** 番号を印の上に浮かせる高さ（m）。 */
const numberLiftMeters = 0.3;
/** 向き合わせの矢印（Issue #108）。点から向きの方へ、この長さ（m）。 */
/** `/lightnav/pose` の矢印（橙 0xff8800）や点（橙）と見分けられる白。 */
const headingArrowColor = 0xffffff;
const headingArrowLengthMeters = 0.9;
const headingArrowHeadLengthMeters = 0.3;
const headingArrowHeadWidthMeters = 0.18;
const degreesPerRadian = 180 / Math.PI;
const headingDegreesDecimalPlaces = 1;
let missionResult = "";
let latestGoalId: Uint8Array | undefined;
const resultListeners = new Set<(message: string) => void>();
/** 最後に mission へ受理された waypoint。一覧がこれと違えば、送り直すまで mission に反映されていない。 */
let sentPoints: readonly Waypoint[] | undefined;
/**
 * 最後に mission へ受理された走り始める点（0 始まり。実際に送った番号）と、それを自動で決めたか。走り始める点だけを変えても、送り直すまで反映されない。
 * 自動で送り、今も自動なら、走り始める点は変えていないとみなす（自動のときの store の番号は 0 のままなので、番号では比べない）。
 */
let sentStart: { index: number; isAutomatic: boolean } | undefined;
const sentListeners = new Set<() => void>();
const unsentChangeNotice = "送信済みの mission には反映されていません。変えた waypoint（走り始める点を含む）は「mission に送信」で送り直したときに反映されます。";

function snapshotOf(points: readonly Waypoint[]): string {
  return JSON.stringify(points.map((point) => [point.x, point.y, point.arrival_radius_m, behaviorKey(point)]));
}

function hasUnsentChange(): boolean {
  if (sentPoints === undefined) return false;
  return snapshotOf(sentPoints) !== snapshotOf(waypointStore.get()) || hasUnsentStartChange();
}

function hasUnsentStartChange(): boolean {
  if (sentStart === undefined) return false;
  if (!waypointStore.isStartChosen()) return !sentStart.isAutomatic;
  return sentStart.isAutomatic || sentStart.index !== waypointStore.startIndex();
}

/** 送る走り始める点を決める。手で選んでいなければ、ロボットの今の位置から通過した点を飛ばす（Issue #45 の決定 4）。押した時点で 1 回だけ決める。 */
function decideStart(points: readonly Waypoint[]): { startIndex: number; decision: StartDecision } {
  if (waypointStore.isStartChosen()) return { startIndex: waypointStore.startIndex(), decision: { isAutomatic: false } };
  const automatic = chooseAutomaticStart(points, getRobotPoseInMap());
  return { startIndex: automatic.startIndex, decision: { isAutomatic: true, ...automatic } };
}

function setMissionResult(message: string): void {
  missionResult = message;
  resultListeners.forEach((listener) => { listener(message); });
}

function isLatestGoal(goalId: Uint8Array): boolean {
  return latestGoalId !== undefined && goalId.every((byte, index) => byte === latestGoalId?.[index]);
}

function clearOverlay(overlay: Group): void {
  for (const child of [...overlay.children]) {
    overlay.remove(child);
    if (child instanceof Sprite) {
      disposeNumberSprite(child as Sprite);
    } else if (child instanceof ArrowHelper) {
      child.dispose();
    } else if (child instanceof Mesh || child instanceof Line) {
      const object = child as Mesh<BufferGeometry, MeshBasicMaterial> | Line<BufferGeometry, LineBasicMaterial>;
      object.geometry.dispose();
      object.material.dispose();
    }
  }
}

function makeButton(text: string, action: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", action);
  return button;
}

function makeCoordinateLabel(name: "x" | "y", point: Waypoint, index: number): HTMLLabelElement {
  const label = document.createElement("label");
  label.textContent = `${name} m `;
  const input = document.createElement("input");
  input.type = "number";
  input.step = "0.01";
  input.dataset["coordinate"] = name;
  input.value = point[name].toFixed(2);
  input.addEventListener("change", () => {
    if (!Number.isFinite(input.valueAsNumber)) {
      input.value = point[name].toFixed(2);
      return;
    }
    const next = { x: point.x, y: point.y, [name]: input.valueAsNumber };
    waypointStore.setPosition(index, next.x, next.y);
  });
  label.append(input, " ");
  return label;
}

function makeLabeledControl(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.append(`${labelText} `, control);
  return label;
}

/** 点ごとの到着時の行動（Issue #108）。profile は lightnav がまだ拒否するので選べず、YAML から読んだ点の表示にだけ出す。 */
function makeBehaviorControls(point: Waypoint, index: number): HTMLDivElement {
  const behavior = behaviorOf(point);
  const container = document.createElement("div");

  const actionSelect = document.createElement("select");
  actionSelect.dataset["role"] = "arrival-action";
  const actions = selectableArrivalActions.includes(behavior.arrival_action) ? selectableArrivalActions : [...selectableArrivalActions, behavior.arrival_action];
  actionSelect.append(...actions.map((action) => {
    const option = document.createElement("option");
    option.value = String(action);
    option.textContent = arrivalActionLabels[action] ?? `行動 ${String(action)}`;
    return option;
  }));
  actionSelect.value = String(behavior.arrival_action);
  actionSelect.addEventListener("change", () => {
    const action = Number(actionSelect.value);
    // 待つ秒数は「待つ」のときだけ使われる。別の行動に変えたら 0 に戻し、入力欄に見えない秒数や YAML の wait_s を残さない。
    waypointStore.setBehavior(index, action === arrivalAction.wait ? { arrival_action: action } : { arrival_action: action, wait_s: 0 });
  });

  const waitInput = document.createElement("input");
  waitInput.type = "number";
  waitInput.min = "0";
  waitInput.max = String(maximumWaitSeconds);
  waitInput.step = "0.5";
  waitInput.dataset["role"] = "wait-seconds";
  waitInput.value = String(behavior.wait_s);
  waitInput.disabled = behavior.arrival_action !== arrivalAction.wait;
  waitInput.addEventListener("change", () => {
    const seconds = waitInput.valueAsNumber;
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > maximumWaitSeconds) {
      waitInput.value = String(behavior.wait_s);
      return;
    }
    waypointStore.setBehavior(index, { wait_s: seconds });
  });

  const alignInput = document.createElement("input");
  alignInput.type = "checkbox";
  alignInput.dataset["role"] = "align-heading";
  alignInput.checked = behavior.align_heading;
  alignInput.addEventListener("change", () => { waypointStore.setBehavior(index, { align_heading: alignInput.checked, heading_rad: behavior.heading_rad }); });

  const headingInput = document.createElement("input");
  headingInput.type = "number";
  headingInput.step = "1";
  headingInput.dataset["role"] = "heading-degrees";
  headingInput.value = (behavior.heading_rad * degreesPerRadian).toFixed(headingDegreesDecimalPlaces);
  headingInput.disabled = !behavior.align_heading;
  headingInput.addEventListener("change", () => {
    if (!Number.isFinite(headingInput.valueAsNumber)) {
      headingInput.value = (behavior.heading_rad * degreesPerRadian).toFixed(headingDegreesDecimalPlaces);
      return;
    }
    waypointStore.setBehavior(index, { heading_rad: headingInput.valueAsNumber / degreesPerRadian });
  });

  const problem = document.createElement("span");
  problem.dataset["role"] = "waypoint-problem";
  const problemText = findWaypointProblem(point) ?? findUnsupportedFeature(point);
  problem.textContent = problemText === undefined ? "" : `この点は今のままでは送れません: ${problemText}`;
  container.append(
    makeLabeledControl("到着時", actionSelect), " ", makeLabeledControl("待つ秒", waitInput), " ",
    makeLabeledControl("向きを合わせる", alignInput), " ", makeLabeledControl("向き °", headingInput), " ", problem,
  );
  return container;
}

function makeInsertAfterButton(points: readonly Waypoint[], index: number): HTMLButtonElement {
  const button = makeButton("この後ろに差し込む", () => { waypointStore.insertAfter(index); });
  button.dataset["role"] = "insert-after";
  // 次の点が無い最後の点では押せない（少し先に足すのではなく、末尾に足すのは 3D のクリック）。
  button.disabled = !canInsertAfter(points, index);
  button.title = button.disabled ? "最後の点です。末尾に足すには 3D の地面をクリックします。" : "次の点との中点に 1 点足します（到着時は通過）。";
  return button;
}

function makeRow(points: readonly Waypoint[], point: Waypoint, index: number): HTMLLIElement {
  const row = document.createElement("li");
  const number = document.createElement("strong");
  number.dataset["role"] = "waypoint-number";
  number.textContent = String(index + 1);
  const radiusLabel = document.createElement("label");
  radiusLabel.textContent = "到達半径 m ";
  const radius = document.createElement("input");
  radius.type = "number";
  radius.min = "0";
  radius.step = "0.1";
  radius.value = String(point.arrival_radius_m);
  radius.addEventListener("change", () => {
    if (!Number.isFinite(radius.valueAsNumber) || radius.valueAsNumber < 0) {
      radius.value = String(point.arrival_radius_m);
      return;
    }
    waypointStore.radius(index, radius.valueAsNumber);
  });
  radiusLabel.append(radius);
  row.append(number, " ", makeCoordinateLabel("x", point, index), makeCoordinateLabel("y", point, index), radiusLabel, makeButton("↑", () => { waypointStore.move(index, -1); }),
    makeButton("↓", () => { waypointStore.move(index, 1); }), makeInsertAfterButton(points, index),
    makeButton("削除", () => { waypointStore.remove(index); }), makeBehaviorControls(point, index));
  return row;
}

function renderList(list: HTMLOListElement, points: readonly Waypoint[]): void {
  list.replaceChildren(...points.map((point, index) => makeRow(points, point, index)));
}

/** 3D の目印と線を描き直し、描いた高さ（z）を返す。ドラッグ中は、まだ保存していない位置を points に入れて呼ぶ。 */
function renderOverlay(overlay: Group, points: readonly Waypoint[]): number {
  clearOverlay(overlay);
  const pose = getRobotPoseInMap();
  const height = pose.isAvailable ? pose.z : 0;
  for (const [index, point] of points.entries()) {
    const marker = new Mesh(new SphereGeometry(markerRadius), new MeshBasicMaterial({ color: markerColor }));
    marker.position.set(point.x, point.y, height);
    const number = createNumberSprite(index + 1, waypointNumberColor);
    number.position.set(point.x, point.y, height + numberLiftMeters);
    overlay.add(marker, number);
    const behavior = behaviorOf(point);
    if (behavior.align_heading && Number.isFinite(behavior.heading_rad)) {
      const direction = new Vector3(Math.cos(behavior.heading_rad), Math.sin(behavior.heading_rad), 0);
      const arrow = new ArrowHelper(direction, new Vector3(point.x, point.y, height), headingArrowLengthMeters, headingArrowColor, headingArrowHeadLengthMeters, headingArrowHeadWidthMeters);
      arrow.name = `heading-${String(index + 1)}`;
      overlay.add(arrow);
    }
  }
  if (points.length < 2) return height;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points.flatMap((point) => [point.x, point.y, height]), 3));
  overlay.add(new Line(geometry, new LineBasicMaterial({ color: markerColor })));
  return height;
}

async function sendMission(client: MissionClient, context: PanelContext): Promise<void> {
  const canSend = () => context.writeGate.isEnabled && context.connections.writing?.state === "connected";
  if (!canSend()) return;
  let goal: ReturnType<typeof createGoal>;
  const createdFrom = waypointStore.get();
  // 確認の画面に出した番号と送る番号を同じにするため、ここで決めた番号を最後まで使う。
  const { startIndex, decision } = decideStart(createdFrom);
  // lightnav が拒否する goal は、確認の画面も出さず、送らずに理由を出す（createGoal も同じ検査で断る）。
  const problem = findGoalProblem(createdFrom, startIndex);
  if (problem !== undefined) {
    setMissionResult(`送っていません: ${problem}`);
    return;
  }
  try {
    goal = createGoal(createdFrom, startIndex);
  } catch (error) {
    setMissionResult(String(error));
    return;
  }
  if (!await confirmMissionSend(goal, createdFrom, sentPoints === undefined ? undefined : { points: sentPoints, startIndex: sentStart?.index ?? 0 }, context, decision) || !canSend()) return;
  latestGoalId = goal.goal_id.uuid.slice();
  try {
    const response = record(await client.sendGoal(goal));
    if (!isLatestGoal(goal.goal_id.uuid)) return;
    if (response["accepted"] !== true) {
      setMissionResult("goal は拒否されました");
      return;
    }
    sentPoints = createdFrom;
    sentStart = { index: startIndex, isAutomatic: decision.isAutomatic };
    sentListeners.forEach((listener) => { listener(); });
    setMissionResult("goal を受理しました。結果を待っています");
    const result = record(await client.getResult(goal.goal_id));
    if (isLatestGoal(goal.goal_id.uuid)) setMissionResult(missionResultText(result));
  } catch (error) {
    if (isLatestGoal(goal.goal_id.uuid)) setMissionResult(`mission の応答失敗: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const mountPanel: MountPanel = (container, context) => {
  const heading = document.createElement("h2");
  heading.textContent = "Waypoints";
  const hint = document.createElement("p");
  hint.textContent = "3D の地面をクリックして配置します（map 座標）。既存の線の近く（地面で 1.5 m 以内）をクリックすると、その線の間に差し込みます。橙色の点をドラッグすると動かせます。x・y は一覧の数値でも直せます。";
  const importMode = createImportModeControl();
  const gamepadImport = createGamepadImportControl(context, importMode);
  const fileControl = createWaypointFileControl();
  const importControl = createWaypointImportControl(importMode);
  const startControl = createStartWaypointControl();
  const list = document.createElement("ol");
  list.classList.add("waypoint-list");
  const unsentNotice = document.createElement("p");
  unsentNotice.dataset["role"] = "unsent-notice";
  const client = new MissionClient(context.connections.writing);
  const send = makeButton("mission に送信", () => { void sendMission(client, context); });
  const result = document.createElement("p");
  result.setAttribute("role", "status");
  result.dataset["role"] = "mission-result";
  result.textContent = missionResult;
  const resultListener = (message: string) => { result.textContent = message; };
  resultListeners.add(resultListener);
  const feedback = document.createElement("p");
  const status = document.createElement("p");
  const previousFeedback = context.topicStore.get(`${actionRoot}/feedback`);
  const previousStatus = context.topicStore.get(`${actionRoot}/status`);
  if (previousFeedback) feedback.textContent = missionFeedbackText(previousFeedback.value);
  if (previousStatus) status.textContent = missionStatusText(previousStatus.value);
  const manualResume = createManualResumeControl(context);
  container.append(heading, hint, importMode.element, gamepadImport.element, fileControl.element, importControl.element, list, unsentNotice, startControl.element, send, result, feedback, manualResume.element, status);
  const overlay = new Group();
  const releaseOverlay = addOverlay(overlay);
  const renderNotice = () => {
    unsentNotice.textContent = hasUnsentChange() ? unsentChangeNotice : "";
  };
  /** 目印を描き、描いた高さを覚える（当たり判定は、見えている点と同じ高さで行うため）。 */
  let drawnHeight = 0;
  const drawOverlay = (points: readonly Waypoint[]) => { drawnHeight = renderOverlay(overlay, points); };
  const render = () => {
    renderList(list, waypointStore.get());
    drawOverlay(waypointStore.get());
    renderNotice();
    send.disabled = !context.writeGate.isEnabled || context.connections.writing?.state !== "connected" || waypointStore.get().length === 0;
  };
  sentListeners.add(renderNotice);
  const releases = [registerDragHandles({
      handles: () => waypointStore.get().map((point) => ({ x: point.x, y: point.y, radiusMeters: markerRadius, height: drawnHeight, token: point })),
      onPreview: (index, point) => {
        drawOverlay(waypointStore.get().map((current, currentIndex) => currentIndex === index ? { ...current, x: point.x, y: point.y } : current));
      },
      onCommit: (index, point) => {
        waypointStore.setPosition(index, point.x, point.y);
        drawOverlay(waypointStore.get());
      },
      onCancel: () => { drawOverlay(waypointStore.get()); },
    }),
    // 既存の線分の近く（地面で 1.5 m 以内）なら、その線分の間に差し込む。そうでなければ末尾に足す。
    onGroundClick(placeWaypointFromClick),
    onGroundClickRejected((reason) => { result.textContent = reason; }),
    waypointStore.subscribe(render), context.writeGate.subscribe(render),
    context.topicStore.subscribe(`${actionRoot}/feedback`, (entry) => { feedback.textContent = missionFeedbackText(entry.value); }),
    context.topicStore.subscribe(`${actionRoot}/status`, (entry) => { status.textContent = missionStatusText(entry.value); })];
  if (context.connections.writing) releases.push(context.connections.writing.on("stateChanged", render));
  render();
  return () => {
    releases.forEach((release) => { release(); });
    gamepadImport.dispose();
    manualResume.dispose();
    fileControl.dispose();
    importControl.dispose();
    startControl.dispose();
    clearOverlay(overlay);
    releaseOverlay();
    resultListeners.delete(resultListener);
    sentListeners.delete(renderNotice);
    container.replaceChildren();
  };
};
