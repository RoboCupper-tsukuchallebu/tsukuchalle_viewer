import { BufferGeometry, Float32BufferAttribute, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, SphereGeometry, Sprite } from "three";
import { staleThresholdMs, topicNames } from "../../config.ts";
import { requestConfirmation } from "../../control/confirmDialog.ts";
import { actionRoot, createGoal, MissionClient, record, type Waypoint } from "../../control/missionClient.ts";
import { missionFeedback, missionResultText, missionFeedbackText, missionStatusText } from "../../control/missionResultText.ts";
import type { MountPanel, PanelContext } from "../../layout/panelContext.ts";
import { waypointStore } from "../../store/waypointStore.ts";
import { createGamepadImportControl } from "./gamepadImportControl.ts";
import { describeChangesFromSent } from "./sentChanges.ts";
import { createNumberSprite, disposeNumberSprite } from "../3d/numberSprite.ts";
import { addOverlay, getRobotPoseInMap, onGroundClick, onGroundClickRejected, registerDragHandles } from "../3d/viewApi.ts";
import { createWaypointFileControl } from "./waypointFileControl.ts";
import { createWaypointImportControl } from "./waypointImportControl.ts";

const markerRadius = 0.2;
const markerColor = 0xffaa00;
/** 点の番号の色。ゲームパッドの点の番号（黄緑）と見分けられるよう、この一覧の点と同じ橙にする。 */
export const waypointNumberColor = markerColor;
/** 番号を印の上に浮かせる高さ（m）。 */
const numberLiftMeters = 0.3;
let missionResult = "";
let latestGoalId: Uint8Array | undefined;
const resultListeners = new Set<(message: string) => void>();
/** 最後に mission へ受理された waypoint。一覧がこれと違えば、送り直すまで mission に反映されていない。 */
let sentPoints: readonly Waypoint[] | undefined;
const sentListeners = new Set<() => void>();
const unsentChangeNotice = "送信済みの mission には反映されていません。変えた waypoint は「mission に送信」で送り直したときに反映されます。";

function snapshotOf(points: readonly Waypoint[]): string {
  return JSON.stringify(points.map((point) => [point.x, point.y, point.arrival_radius_m]));
}

function hasUnsentChange(): boolean {
  return sentPoints !== undefined && snapshotOf(sentPoints) !== snapshotOf(waypointStore.get());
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

function makeRow(point: Waypoint, index: number): HTMLLIElement {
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
    makeButton("↓", () => { waypointStore.move(index, 1); }),
    makeButton("削除", () => { waypointStore.remove(index); }));
  return row;
}

function renderList(list: HTMLOListElement, points: readonly Waypoint[]): void {
  list.replaceChildren(...points.map((point, index) => makeRow(point, index)));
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
  }
  if (points.length < 2) return height;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points.flatMap((point) => [point.x, point.y, height]), 3));
  overlay.add(new Line(geometry, new LineBasicMaterial({ color: markerColor })));
  return height;
}

function confirmation(goal: ReturnType<typeof createGoal>, current: readonly Waypoint[], context: PanelContext) {
  const points = goal.goal.waypoints;
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return Promise.resolve(false);
  const pose = getRobotPoseInMap();
  const localization = record(context.topicStore.get(topicNames.localizationStatus)?.value)["state"];
  const currentIndex = missionFeedback(context.topicStore.get(`${actionRoot}/feedback`)?.value)["current_waypoint_index"];
  const currentText = typeof currentIndex === "number" ? `（現在 ${currentIndex + 1} 番目）` : "";
  const warnings = [`実行中の mission ${currentText}は打ち切られ、新しい goal に置き換えられます（preempt）。`];
  const localizationAge = context.topicStore.ageMs(topicNames.localizationStatus);
  if (localization !== 1 || localizationAge === undefined || localizationAge > staleThresholdMs.status) {
    warnings.push("自己位置が TRACKING ではないか、情報が古くなっています。");
  }
  return requestConfirmation({ title: "waypoint の送信", lines: [
    `${points.length} 件、map 座標`,
    `最初: ${first.x.toFixed(2)}, ${first.y.toFixed(2)} / 最後: ${last.x.toFixed(2)}, ${last.y.toFixed(2)}`,
    `自己位置: ${localization === 1 ? "TRACKING" : "TRACKING 以外または不明"}`,
    `最初までの距離: ${pose.isAvailable ? `${Math.hypot(first.x - pose.x, first.y - pose.y).toFixed(2)} m` : `不明（${pose.reason}）`}`,
    ...describeChangesFromSent(sentPoints, current),
  ], warnings, confirmLabel: "送信" });
}

async function sendMission(client: MissionClient, context: PanelContext): Promise<void> {
  const canSend = () => context.writeGate.isEnabled && context.connections.writing?.state === "connected";
  if (!canSend()) return;
  let goal: ReturnType<typeof createGoal>;
  const createdFrom = waypointStore.get();
  try {
    goal = createGoal(createdFrom);
  } catch (error) {
    setMissionResult(String(error));
    return;
  }
  if (!await confirmation(goal, createdFrom, context) || !canSend()) return;
  latestGoalId = goal.goal_id.uuid.slice();
  try {
    const response = record(await client.sendGoal(goal));
    if (!isLatestGoal(goal.goal_id.uuid)) return;
    if (response["accepted"] !== true) {
      setMissionResult("goal は拒否されました");
      return;
    }
    sentPoints = createdFrom;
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
  hint.textContent = "3D の地面をクリックして配置します（map 座標）。橙色の点をドラッグすると動かせます。x・y は一覧の数値でも直せます。";
  const gamepadImport = createGamepadImportControl(context);
  const fileControl = createWaypointFileControl();
  const importControl = createWaypointImportControl();
  const list = document.createElement("ol");
  list.classList.add("waypoint-list");
  const unsentNotice = document.createElement("p");
  unsentNotice.dataset["role"] = "unsent-notice";
  const client = new MissionClient(context.connections.writing);
  const send = makeButton("mission に送信", () => { void sendMission(client, context); });
  const result = document.createElement("p");
  result.setAttribute("role", "status");
  result.textContent = missionResult;
  const resultListener = (message: string) => { result.textContent = message; };
  resultListeners.add(resultListener);
  const feedback = document.createElement("p");
  const status = document.createElement("p");
  const previousFeedback = context.topicStore.get(`${actionRoot}/feedback`);
  const previousStatus = context.topicStore.get(`${actionRoot}/status`);
  if (previousFeedback) feedback.textContent = missionFeedbackText(previousFeedback.value);
  if (previousStatus) status.textContent = missionStatusText(previousStatus.value);
  container.append(heading, hint, gamepadImport.element, fileControl.element, importControl.element, list, unsentNotice, send, result, feedback, status);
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
    onGroundClick((point) => { waypointStore.add(point.x, point.y); }),
    onGroundClickRejected((reason) => { result.textContent = reason; }),
    waypointStore.subscribe(render), context.writeGate.subscribe(render),
    context.topicStore.subscribe(`${actionRoot}/feedback`, (entry) => { feedback.textContent = missionFeedbackText(entry.value); }),
    context.topicStore.subscribe(`${actionRoot}/status`, (entry) => { status.textContent = missionStatusText(entry.value); })];
  if (context.connections.writing) releases.push(context.connections.writing.on("stateChanged", render));
  render();
  return () => {
    releases.forEach((release) => { release(); });
    gamepadImport.dispose();
    fileControl.dispose();
    importControl.dispose();
    clearOverlay(overlay);
    releaseOverlay();
    resultListeners.delete(resultListener);
    sentListeners.delete(renderNotice);
    container.replaceChildren();
  };
};
