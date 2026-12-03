// 走行のデバッグ表示の購読と文字の更新。閲覧用の接続で購読するだけで、書き込み用の接続には何も送らない。
import { staleThresholdMs, topicNames } from "../../config.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import type { ControlsForm } from "./controlsForm.ts";
import {
  formatArcCandidates, formatFollowStatus, formatObstacleDebug, formatVelocityCommand, readPoseStamped,
} from "./navigationDebugData.ts";
import type { NavigationDebugLayer } from "./navigationDebugLayer.ts";

const textRefreshIntervalMs = 1000;

const debugTopics = [
  topicNames.navigationPose,
  topicNames.commandVelocity,
  topicNames.rawCommandVelocity,
  topicNames.followStatus,
  topicNames.obstacleStatus,
  topicNames.arcCandidates,
] as const;

function formatPose(value: unknown): string {
  if (value === undefined) return "姿勢: データなし";
  const pose = readPoseStamped(value);
  if (!pose) return "姿勢: 形式を読めません";
  const degrees = (pose.yawRadians * 180) / Math.PI;
  return `姿勢（${pose.frame}）: x ${pose.x.toFixed(2)} / y ${pose.y.toFixed(2)} / 向き ${degrees.toFixed(1)}°`;
}

const lineFormatters: [string, (value: unknown) => string][] = [
  [topicNames.followStatus, formatFollowStatus],
  [topicNames.commandVelocity, (value) => formatVelocityCommand("速度指令 /cmd_vel", value)],
  [topicNames.rawCommandVelocity, (value) => formatVelocityCommand("controller の指令 /lightnav/cmd_vel_raw", value)],
  [topicNames.navigationPose, formatPose],
  [topicNames.obstacleStatus, formatObstacleDebug],
  [topicNames.arcCandidates, formatArcCandidates],
];

export function navigationDebugLines(context: Pick<PanelContext, "topicStore">): { text: string; isStale: boolean }[] {
  return lineFormatters.map(([topic, format]) => {
    const text = format(context.topicStore.get(topic)?.value);
    const ageMs = context.topicStore.ageMs(topic);
    const isStale = ageMs !== undefined && ageMs > staleThresholdMs.status;
    return { text: isStale ? `${text}（${Math.floor(ageMs / 1000)} 秒前の値）` : text, isStale };
  });
}

export function createNavigationDebugController(
  context: PanelContext,
  form: ControlsForm,
  layer: NavigationDebugLayer,
  refresh: () => void,
  report: (key: string, reason: string) => void,
): () => void {
  const client = context.connections.viewing;
  let releases: (() => void)[] = [];

  function renderText(): void {
    form.navigationDebugText.replaceChildren(...navigationDebugLines(context).map(({ text, isStale }) => {
      const line = document.createElement("p");
      line.textContent = text;
      if (isStale) line.className = "is-stale";
      return line;
    }));
  }
  function receive(key: string, label: string, isReadable: boolean): void {
    report(key, isReadable ? "" : `${label}: 形式を読めません`);
    renderText();
    refresh();
  }
  function disable(): void {
    releases.forEach((release) => { release(); });
    releases = [];
    layer.clear();
    form.navigationDebugText.hidden = true;
    form.navigationDebugText.replaceChildren();
    report("navigationPose", "");
    report("navigationCommand", "");
    report("arcCandidates", "");
    refresh();
  }
  function enable(): void {
    form.navigationDebugText.hidden = false;
    releases = debugTopics.map((topic) => client.subscribeToTopic(topic));
    const store = context.topicStore;
    releases.push(
      store.subscribe(topicNames.navigationPose, (entry) => { receive("navigationPose", "ロボットの姿勢", layer.updatePose(entry.value)); }),
      store.subscribe(topicNames.commandVelocity, (entry) => { receive("navigationCommand", "速度指令", layer.updateCommand(entry.value)); }),
      store.subscribe(topicNames.arcCandidates, (entry) => { receive("arcCandidates", "回避の候補", layer.updateArcCandidates(entry.value)); }),
      store.subscribe(topicNames.rawCommandVelocity, renderText),
      store.subscribe(topicNames.followStatus, renderText),
      store.subscribe(topicNames.obstacleStatus, renderText),
    );
    // 購読する前に届いていた値も出す（path と同じく、ストアには最後の値が残っている）。
    const pose = store.get(topicNames.navigationPose);
    if (pose) layer.updatePose(pose.value);
    const command = store.get(topicNames.commandVelocity);
    if (command) layer.updateCommand(command.value);
    const timer = setInterval(renderText, textRefreshIntervalMs);
    releases.push(() => { clearInterval(timer); });
    renderText();
    refresh();
  }
  /** 「走行デバッグを表示」の状態に購読を合わせる。スイッチが変わったときと、起動時に既に ON のときに呼ぶ。 */
  function applyNavigationDebugSwitch(): void {
    disable();
    if (form.navigationDebug.checked) enable();
  }
  form.navigationDebug.onchange = applyNavigationDebugSwitch;
  if (form.navigationDebug.checked) applyNavigationDebugSwitch();
  return () => {
    disable();
    layer.dispose();
  };
}
