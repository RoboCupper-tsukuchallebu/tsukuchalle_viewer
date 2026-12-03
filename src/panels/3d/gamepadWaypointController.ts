// ゲームパッドで登録した waypoint の購読。閲覧用の接続で購読するだけで、書き込み用の接続には何も送らない。
import { topicNames } from "../../config.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import type { ControlsForm } from "./controlsForm.ts";
import { gamepadWaypointLabel, type GamepadWaypointLayer } from "./gamepadWaypointLayer.ts";

/** 形式の警告の key。TF の理由（sceneRefresher の "gamepadWaypoints"）と分ける。同じ key だと、再描画が警告を消してしまう。 */
const formatStatusKey = "gamepadWaypointsFormat";

export function createGamepadWaypointController(
  context: PanelContext,
  form: ControlsForm,
  layer: GamepadWaypointLayer,
  refresh: () => void,
  report: (key: string, reason: string) => void,
): () => void {
  const client = context.connections.viewing;
  let releases: (() => void)[] = [];

  function disable(): void {
    releases.forEach((release) => { release(); });
    releases = [];
    layer.clear();
    report(formatStatusKey, "");
    refresh();
  }
  /**
   * 購読すると、transient_local なので最後の 1 通（登録済みの全点）が届く。届かなければ（サービスが止まっている）何も出さない。
   * ストアに残っている古い値は使わない（OFF の間に取り消されていても、止まった publisher の古い点を出さないため）。
   */
  function enable(): void {
    releases = [
      client.subscribeToTopic(topicNames.gamepadWaypoints),
      context.topicStore.subscribe(topicNames.gamepadWaypoints, (entry) => {
        report(formatStatusKey, layer.update(entry.value) ? "" : `${gamepadWaypointLabel}: 形式を読めません`);
        refresh();
      }),
    ];
  }
  /** 「ゲームパッドの waypoint を表示」の状態に購読を合わせる。スイッチが変わったときと、起動時に既に ON のときに呼ぶ。 */
  function applyGamepadWaypointSwitch(): void {
    disable();
    if (form.gamepadWaypoints.checked) enable();
  }
  form.gamepadWaypoints.onchange = applyGamepadWaypointSwitch;
  if (form.gamepadWaypoints.checked) enable();
  return () => {
    disable();
    layer.dispose();
  };
}
