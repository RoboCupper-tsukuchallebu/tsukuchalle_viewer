import { ArrowHelper, Group, Mesh, MeshBasicMaterial, SphereGeometry, Vector3 } from "three";
import { requestConfirmation } from "../../control/confirmDialog.ts";
import { describeInitialPose, type InitialPose } from "../../control/initialPose.ts";
import { actionRoot, MissionClient } from "../../control/missionClient.ts";
import { createElement } from "../../layout/dom.ts";
import type { MountPanel } from "../../layout/panelContext.ts";
import { topicNames } from "../../config.ts";
import { localizationSummary } from "../status/statusData.ts";
import { transformTreeFor } from "../3d/transformTree.ts";
import { addOverlay, getLastKnownRobotHeight, getMapHeightAt, isInitialPoseMode, onInitialPoseModeChange, onInitialPosePick, setInitialPoseMode } from "../3d/viewApi.ts";
import { applyPick, describeLastPoseHeight, emptyPoseFormState, parsePoseForm, refreshHeightForPosition, type PoseFormState } from "./poseForm.ts";
import { findSendBlocker, missionRunningRemainingMs, resetWarnings, sendBlockReasons } from "./sendGuard.ts";
import { createEvaluationScheduler } from "./evaluationScheduler.ts";
import { describeEvaluationForConfirmation, presentEvaluation } from "./evaluationView.ts";
import { createScanPreview } from "./scanPreview.ts";
import "./initialPose.css";

const markerColor = 0x44ff88;
const markerRadius = 0.25;
const arrowLength = 1.5;
const timeoutMessage = "応答がありません";

/** タブを切り替えて開き直しても、入力を残す（ページを開き直すと消える）。 */
let draft: PoseFormState = emptyPoseFormState();

function clearOverlay(overlay: Group): void {
  for (const child of [...overlay.children]) {
    overlay.remove(child);
    if (child instanceof Mesh) {
      (child.geometry as SphereGeometry).dispose();
      (child.material as MeshBasicMaterial).dispose();
    } else if (child instanceof ArrowHelper) {
      child.dispose();
    }
  }
}

function labeledInput(labelText: string, input: HTMLInputElement, control: string): HTMLLabelElement {
  const label = createElement("label");
  label.append(labelText, input);
  input.dataset["control"] = control;
  return label;
}

function numberInput(step: string): HTMLInputElement {
  const input = createElement("input");
  input.type = "number";
  input.step = step;
  input.inputMode = "decimal";
  return input;
}

function describeResponseFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message === timeoutMessage) return "応答がありません。位置合わせが続いている可能性があります。自己位置の状態を確かめてください。";
  return `送信に失敗しました: ${message}`;
}

export const mountPanel: MountPanel = (container, context) => {
  const client = new MissionClient(context.connections.writing);
  const heading = createElement("h2", undefined, "初期位置（自己位置推定）");
  const hint = createElement("p", undefined, "自己位置推定が初期位置待ち（INITIALIZING）のときや、位置がずれたときに、map 座標で初期位置を入れます。地図で設定すると上から見る表示になり、クリックで位置、ドラッグで向きを決められます（ホイール・右ドラッグ・2 本指で拡大と移動）。決めた位置・向きに今のスキャンを重ね、照合の当たりを出します。");
  const modeButton = createElement("button", undefined, "");
  modeButton.type = "button";
  modeButton.dataset["control"] = "initial-pose-mode";
  const x = numberInput("0.1");
  const y = numberInput("0.1");
  const z = numberInput("0.1");
  const yawSpecified = createElement("input");
  yawSpecified.type = "checkbox";
  const yaw = numberInput("1");
  const zSource = createElement("p", "initial-pose-z-source");
  zSource.dataset["control"] = "initial-pose-z-source";
  // 送信ボタンが押せない理由（複数なら全部）。ボタンの直前に文字で出す。
  const blockers = createElement("ul", "initial-pose-blockers");
  blockers.dataset["control"] = "initial-pose-blockers";
  blockers.setAttribute("role", "status");
  const sendButton = createElement("button", undefined, "初期位置を送信…");
  sendButton.type = "button";
  sendButton.dataset["control"] = "initial-pose-send";
  const result = createElement("p");
  result.setAttribute("role", "status");
  result.dataset["control"] = "initial-pose-result";
  const localization = createElement("p");
  localization.dataset["control"] = "initial-pose-localization";
  const scanStatus = createElement("p", "initial-pose-scan-status");
  scanStatus.dataset["control"] = "initial-pose-scan-status";
  const evaluationText = createElement("p", "initial-pose-evaluation");
  evaluationText.dataset["control"] = "initial-pose-evaluation";
  evaluationText.setAttribute("role", "status");
  const evaluateButton = createElement("button", undefined, "もう一度評価");
  evaluateButton.type = "button";
  evaluateButton.dataset["control"] = "initial-pose-evaluate";
  const yawLabel = createElement("label");
  yawLabel.append(yawSpecified, " 向きを指定する（外すと yaw 未指定。静止スキャンの照合で決める）");
  yawSpecified.dataset["control"] = "initial-pose-yaw-specified";
  container.append(heading, hint, modeButton, labeledInput("x (m) ", x, "initial-pose-x"), labeledInput("y (m) ", y, "initial-pose-y"),
    labeledInput("z (m) ", z, "initial-pose-z"), zSource, yawLabel, labeledInput("yaw (度。+x が 0、反時計回り) ", yaw, "initial-pose-yaw"),
    scanStatus, evaluationText, evaluateButton, blockers, sendButton, result, localization);

  const overlay = new Group();
  const releaseOverlay = addOverlay(overlay);
  // スキャンは別の Group に置く（overlay は描き直しのたびに中身を捨てる）。
  const scanOverlay = new Group();
  const releaseScanOverlay = addOverlay(scanOverlay);
  const scanPreview = createScanPreview({
    client: context.connections.viewing,
    transformTree: transformTreeFor(context.topicStore),
    overlay: scanOverlay,
    onStatus: (text) => { scanStatus.textContent = text; },
  });
  // 照合の当たりは読むだけのサービスなので、書き込みのスイッチは求めない（書き込み用の接続は要る）。
  const evaluation = createEvaluationScheduler({
    evaluate: (candidate) => client.evaluatePose(candidate),
    onChange: (state) => {
      const presented = presentEvaluation(state);
      evaluationText.textContent = presented.text;
      evaluationText.dataset["grade"] = presented.grade;
    },
  });
  let isSending = false;

  const writeToInputs = () => {
    x.value = draft.x;
    y.value = draft.y;
    z.value = draft.z;
    yawSpecified.checked = draft.isYawSpecified;
    yaw.value = draft.yawDegrees;
    yaw.disabled = !draft.isYawSpecified;
    zSource.textContent = draft.zSource === "" ? "" : `z: ${draft.zSource}`;
  };
  const readFromInputs = () => {
    draft = { ...draft, x: x.value, y: y.value, z: z.value, isYawSpecified: yawSpecified.checked, yawDegrees: yaw.value };
  };
  const renderPreview = (pose: InitialPose) => {
    const origin = new Vector3(pose.x, pose.y, pose.z);
    const marker = new Mesh(new SphereGeometry(markerRadius), new MeshBasicMaterial({ color: markerColor }));
    marker.position.copy(origin);
    overlay.add(marker);
    if (pose.yawRadians !== undefined) {
      overlay.add(new ArrowHelper(new Vector3(Math.cos(pose.yawRadians), Math.sin(pose.yawRadians), 0), origin, arrowLength, markerColor));
    }
  };
  const canSend = () => context.writeGate.isEnabled && context.connections.writing?.state === "connected";
  // mission が終わると feedback が止まり、描き直す契機が無くなる。判定の期限が切れる時刻に 1 回描き直す（走行中の理由が出ている間だけ）。
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const render = () => {
    clearTimeout(expiryTimer);
    const remainingMs = missionRunningRemainingMs(context.topicStore);
    if (remainingMs !== undefined) expiryTimer = setTimeout(render, remainingMs + 1);
    const parsed = parsePoseForm(draft);
    clearOverlay(overlay);
    if (parsed.isValid) renderPreview(parsed.pose);
    const candidatePose = parsed.isValid && parsed.pose.yawRadians !== undefined ? { ...parsed.pose, yawRadians: parsed.pose.yawRadians } : undefined;
    scanPreview.setPose(candidatePose);
    evaluation.setCandidate(candidatePose && { x: candidatePose.x, y: candidatePose.y, yawRadians: candidatePose.yawRadians });
    scanPreview.setActive(isInitialPoseMode());
    const reasons = sendBlockReasons({
      isWriteEnabled: context.writeGate.isEnabled,
      isWritingConnected: context.connections.writing?.state === "connected",
      inputProblem: parsed.isValid ? undefined : parsed.reason,
      isSending,
      missionBlocker: findSendBlocker(context.topicStore),
    });
    blockers.replaceChildren(...reasons.map((reason) => createElement("li", undefined, reason)));
    modeButton.textContent = isInitialPoseMode() ? "地図で設定中（押すと終了）" : "地図をクリックして設定";
    modeButton.setAttribute("aria-pressed", String(isInitialPoseMode()));
    sendButton.disabled = reasons.length > 0;
    yaw.disabled = !draft.isYawSpecified;
  };
  const renderLocalization = () => {
    localization.textContent = localizationSummary(context.topicStore.get(topicNames.localizationStatus)).text;
  };

  const confirm = (pose: InitialPose): Promise<boolean> => {
    const warnings = resetWarnings(context.topicStore);
    const robotHeight = getLastKnownRobotHeight();
    const evaluated = pose.yawRadians === undefined ? undefined : evaluation.resultFor({ x: pose.x, y: pose.y, yawRadians: pose.yawRadians });
    const lines = [
      ...describeInitialPose(pose), draft.zSource === "" ? "z: 入力した値" : `z: ${draft.zSource}`,
      describeEvaluationForConfirmation(evaluated, pose.yawRadians !== undefined),
    ];
    if (robotHeight) lines.push(`参考: 前回の自己位置の z は ${robotHeight.z.toFixed(2)} m（${robotHeight.frame}）`);
    return requestConfirmation({ title: "初期位置の送信", lines, warnings, confirmLabel: "送信" });
  };
  const send = async () => {
    const parsed = parsePoseForm(draft);
    if (!parsed.isValid || !canSend() || isSending) return;
    const blocker = findSendBlocker(context.topicStore);
    if (blocker) {
      result.textContent = blocker;
      return;
    }
    if (!await confirm(parsed.pose) || !canSend()) return;
    const blockerAfterConfirmation = findSendBlocker(context.topicStore);
    if (blockerAfterConfirmation) {
      result.textContent = blockerAfterConfirmation;
      return;
    }
    isSending = true;
    result.textContent = "送信中…";
    render();
    try {
      const response = await client.setInitialPose(parsed.pose);
      result.textContent = response.accepted ? `受理されました: ${response.message}` : `拒否されました: ${response.message}`;
    } catch (error) {
      result.textContent = describeResponseFailure(error);
    } finally {
      isSending = false;
      render();
      renderLocalization();
    }
  };

  const onInput = () => {
    const isZEdited = z.value !== draft.z;
    const isPositionEdited = x.value !== draft.x || y.value !== draft.y;
    readFromInputs();
    if (isZEdited) {
      // z を手で変えたら、決めた方法の説明は外す。
      draft = { ...draft, zSource: "" };
    } else if (isPositionEdited) {
      // x, y を手で変えたら、自分で入れた z でなければ、新しい位置の地図の高さで取り直す。
      const parsedX = x.valueAsNumber;
      const parsedY = y.valueAsNumber;
      draft = refreshHeightForPosition(draft, Number.isFinite(parsedX) && Number.isFinite(parsedY) ? getMapHeightAt(parsedX, parsedY) : undefined);
    }
    writeToInputs();
    render();
  };
  [x, y, z, yaw, yawSpecified].forEach((input) => { input.addEventListener("input", onInput); });
  modeButton.addEventListener("click", () => { setInitialPoseMode(!isInitialPoseMode()); });
  sendButton.addEventListener("click", () => { void send(); });
  evaluateButton.addEventListener("click", () => { evaluation.reevaluate(); });

  // 今の推定位置の z を、z が空のときの既定にする。
  if (draft.z.trim() === "") {
    const height = getLastKnownRobotHeight();
    if (height !== undefined) draft = { ...draft, z: height.z.toFixed(2), zSource: describeLastPoseHeight(height.frame) };
  }

  const releases = [
    onInitialPosePick((pick) => {
      draft = applyPick(draft, pick, getLastKnownRobotHeight());
      writeToInputs();
      render();
    }),
    onInitialPoseModeChange(render),
    context.writeGate.subscribe(render),
    context.topicStore.subscribe(topicNames.localizationStatus, renderLocalization),
    context.topicStore.subscribe(`${actionRoot}/feedback`, render),
  ];
  if (context.connections.writing) {
    releases.push(context.connections.writing.on("stateChanged", (state) => {
      render();
      // つながり直したら（lightnav が後から起きたときも）、今の候補で評価し直す。
      if (state === "connected") evaluation.reevaluate();
    }));
  }
  writeToInputs();
  render();
  renderLocalization();
  return () => {
    clearTimeout(expiryTimer);
    evaluation.dispose();
    scanPreview.dispose();
    releaseScanOverlay();
    setInitialPoseMode(false);
    releases.forEach((release) => { release(); });
    clearOverlay(overlay);
    releaseOverlay();
    container.replaceChildren();
  };
};
