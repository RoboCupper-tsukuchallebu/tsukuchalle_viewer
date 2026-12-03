// ゲームパッドで登録した waypoint の表示。取得元（閲覧用の接続で購読する）から読むだけで、書き込み用の接続には何も送らない。
import { acquireGamepadWaypointSource, type GamepadWaypointSource } from "../../control/gamepadWaypointSource.ts";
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
  let releases: (() => void)[] = [];

  function disable(): void {
    releases.forEach((release) => { release(); });
    releases = [];
    layer.clear();
    report(formatStatusKey, "");
    refresh();
  }
  /**
   * 取得元（Waypoints パネルと共有）の今の状態を出す。値は「今の wire の購読が始まってから届いた最後の値」だけなので、
   * ストアに残っている古い値は出さない。サービスが止まった（unadvertise・切断）ときと、まだ届かないときは、何も出さない。
   */
  function showCurrentWaypoints(source: GamepadWaypointSource): void {
    const latest = source.snapshot().latest;
    if (latest === undefined) {
      layer.clear();
      report(formatStatusKey, "");
    } else {
      report(formatStatusKey, layer.update(latest.value) ? "" : `${gamepadWaypointLabel}: 形式を読めません`);
    }
    refresh();
  }
  /**
   * 取得元の参照を持つ。取得元の購読が始まると transient_local で最後の 1 通（登録済みの全点）が届く。届かなければ（サービスが止まっている）何も出さない。
   * Waypoints パネルが参照を持っている間は購読が続くので、OFF → ON では、取得元が持つ値がすぐ出る（再送は無い）。
   */
  function enable(): void {
    const source = acquireGamepadWaypointSource(context.connections.viewing, context.topicStore);
    releases = [source.subscribe(() => { showCurrentWaypoints(source); }), () => { source.release(); }];
    showCurrentWaypoints(source);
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
