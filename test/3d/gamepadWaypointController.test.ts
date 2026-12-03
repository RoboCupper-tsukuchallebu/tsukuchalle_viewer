// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { Scene, Sprite } from "three";
import { topicNames } from "../../src/config.ts";
import { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import { acquireGamepadWaypointSource } from "../../src/control/gamepadWaypointSource.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { ChannelAnnouncingClient, pathChannel } from "../support/channelAnnouncingClient.ts";
import { createControlsForm } from "../../src/panels/3d/controlsForm.ts";
import { createGamepadWaypointController } from "../../src/panels/3d/gamepadWaypointController.ts";
import { createGamepadWaypointLayer } from "../../src/panels/3d/gamepadWaypointLayer.ts";

const header = { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" };
function pathOf(count: number) {
  return {
    header,
    poses: Array.from({ length: count }, (_, index) => ({ header, pose: { position: { x: index, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } })),
  };
}

function setup() {
  const viewing = new ChannelAnnouncingClient();
  const writing = new FoxgloveClient({ url: "" });
  const releaseTopic = vi.fn();
  const viewingSubscribe = vi.spyOn(viewing, "subscribeToTopic").mockReturnValue(releaseTopic);
  const writingSubscribe = vi.spyOn(writing, "subscribeToTopic");
  const writingCall = vi.spyOn(writing, "callService");
  const topicStore = new TopicStore();
  const scene = new Scene();
  const layer = createGamepadWaypointLayer(scene);
  const form = createControlsForm();
  const refresh = vi.fn();
  const report = vi.fn();
  const context = { connections: { viewing, writing }, topicStore } as unknown as Parameters<typeof createGamepadWaypointController>[0];
  const dispose = createGamepadWaypointController(context, form, layer, refresh, report);
  const spriteNames = () => { const names: string[] = []; scene.traverse((object) => { if (object instanceof Sprite) names.push(object.name); }); return names; };
  const toggle = (isOn: boolean) => { form.gamepadWaypoints.checked = isOn; form.gamepadWaypoints.dispatchEvent(new Event("change")); };
  return { viewing, viewingSubscribe, writingSubscribe, writingCall, releaseTopic, topicStore, form, refresh, report, dispose, spriteNames, toggle };
}

it("スイッチは既定で ON で、起動時に閲覧用の接続でこのトピックを購読する", () => {
  const { form, viewingSubscribe, dispose } = setup();
  expect(form.gamepadWaypoints.checked).toBe(true);
  expect(viewingSubscribe.mock.calls.map(([topic]) => topic)).toEqual([topicNames.gamepadWaypoints]);
  expect(topicNames.gamepadWaypoints).toBe("/lightnav/gamepad_waypoints");
  dispose();
});

it("届いた Path の点を出し、取り消しで減り、空の Path で消える", () => {
  const { topicStore, spriteNames, dispose } = setup();
  topicStore.put(topicNames.gamepadWaypoints, pathOf(3), 0n);
  expect(spriteNames()).toEqual(["1", "2", "3"]);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(2), 0n);
  expect(spriteNames()).toEqual(["1", "2"]);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(0), 0n);
  expect(spriteNames()).toEqual([]);
  dispose();
});

it("読めない値は何も変えず、理由を出す。読めれば理由を消す", () => {
  const { topicStore, report, dispose } = setup();
  topicStore.put(topicNames.gamepadWaypoints, { poses: "x" }, 0n);
  expect(report).toHaveBeenLastCalledWith("gamepadWaypointsFormat", "ゲームパッドの waypoint: 形式を読めません");
  topicStore.put(topicNames.gamepadWaypoints, pathOf(1), 0n);
  expect(report).toHaveBeenLastCalledWith("gamepadWaypointsFormat", "");
  dispose();
});

it("届かなくてもエラーにならず、何も出さない", () => {
  const { spriteNames, report, dispose } = setup();
  expect(spriteNames()).toEqual([]);
  expect(report).not.toHaveBeenCalledWith("gamepadWaypointsFormat", expect.stringMatching(/.+/));
  dispose();
});

it("OFF にすると購読をやめ、点を消し、以後の値を無視する。ON に戻すと再び購読する", () => {
  const { topicStore, releaseTopic, viewingSubscribe, spriteNames, toggle, dispose } = setup();
  topicStore.put(topicNames.gamepadWaypoints, pathOf(2), 0n);
  toggle(false);
  expect(releaseTopic).toHaveBeenCalledTimes(1);
  expect(spriteNames()).toEqual([]);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(3), 0n);
  expect(spriteNames()).toEqual([]);
  toggle(true);
  expect(viewingSubscribe).toHaveBeenCalledTimes(2);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(3), 0n);
  expect(spriteNames()).toEqual(["1", "2", "3"]);
  dispose();
});

it("起動時に OFF なら購読しない", () => {
  const viewing = new FoxgloveClient({ url: "" });
  const viewingSubscribe = vi.spyOn(viewing, "subscribeToTopic");
  const form = createControlsForm();
  form.gamepadWaypoints.checked = false;
  const dispose = createGamepadWaypointController(
    { connections: { viewing, writing: null }, topicStore: new TopicStore() } as unknown as Parameters<typeof createGamepadWaypointController>[0],
    form, createGamepadWaypointLayer(new Scene()), vi.fn(), vi.fn(),
  );
  expect(viewingSubscribe).not.toHaveBeenCalled();
  dispose();
});

it("書き込み用の接続には購読も呼び出しも送らない", () => {
  const { writingSubscribe, writingCall, topicStore, toggle, dispose } = setup();
  topicStore.put(topicNames.gamepadWaypoints, pathOf(2), 0n);
  toggle(false);
  toggle(true);
  dispose();
  expect(writingSubscribe).not.toHaveBeenCalled();
  expect(writingCall).not.toHaveBeenCalled();
});

it("片付けると購読を解除し、点を消す", () => {
  const { topicStore, releaseTopic, spriteNames, dispose } = setup();
  topicStore.put(topicNames.gamepadWaypoints, pathOf(2), 0n);
  dispose();
  expect(releaseTopic).toHaveBeenCalledTimes(1);
  expect(spriteNames()).toEqual([]);
});

it("Waypoints パネルが購読を持っている間に、スイッチを OFF → ON にすると、再送なしで同じ点がすぐ戻る", () => {
  const { viewing, topicStore, spriteNames, toggle, dispose } = setup();
  const waypointsPanel = acquireGamepadWaypointSource(viewing, topicStore);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(3), 0n);
  expect(spriteNames()).toEqual(["1", "2", "3"]);

  toggle(false);
  expect(spriteNames()).toEqual([]);
  toggle(true);

  expect(spriteNames()).toEqual(["1", "2", "3"]);
  dispose();
  waypointsPanel.release();
});

it("ストアに前回の値が残っていても、作り直した直後は何も出さない（購読後に届いた値だけを出す）", () => {
  const { viewing, topicStore, spriteNames, dispose } = setup();
  topicStore.put(topicNames.gamepadWaypoints, pathOf(3), 0n);
  dispose();
  expect(spriteNames()).toEqual([]);

  const form = createControlsForm();
  const scene = new Scene();
  const again = createGamepadWaypointController(
    { connections: { viewing, writing: null }, topicStore } as unknown as Parameters<typeof createGamepadWaypointController>[0],
    form, createGamepadWaypointLayer(scene), vi.fn(), vi.fn(),
  );

  const names: string[] = [];
  scene.traverse((object) => { if (object instanceof Sprite) names.push(object.name); });
  expect(names).toEqual([]);
  again();
});

it("サービスが止まる（unadvertise）と点を消し、エラーは出さない。再 advertise と再送で戻る", () => {
  const { viewing, topicStore, report, spriteNames, dispose } = setup();
  viewing.announceChannels([pathChannel(5)]);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(3), 0n);
  expect(spriteNames()).toEqual(["1", "2", "3"]);

  viewing.announceChannels([]);
  expect(spriteNames()).toEqual([]);
  expect(report).toHaveBeenLastCalledWith("gamepadWaypointsFormat", "");

  viewing.announceChannels([pathChannel(5)]);
  expect(spriteNames()).toEqual([]);
  topicStore.put(topicNames.gamepadWaypoints, pathOf(2), 0n);
  expect(spriteNames()).toEqual(["1", "2"]);
  dispose();
});
