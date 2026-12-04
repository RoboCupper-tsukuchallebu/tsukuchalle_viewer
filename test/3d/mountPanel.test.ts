// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { Object3D } from "three";
import fixtures from "../fixtures/rosMessages.json";
import { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import { createChannelDecoder } from "../../src/decoding/channelDecoder.ts";
import { storageKeys, topicNames } from "../../src/config.ts";
import { CloudLayer } from "../../src/panels/3d/cloudLayer.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { mountPanel } from "../../src/panels/3d/index.ts";
import { addOverlay, getRobotPoseInMap } from "../../src/panels/3d/viewApi.ts";
import { missingTopicHintText } from "../../src/panels/3d/controlsForm.ts";
import { ChannelAnnouncingClient } from "../support/channelAnnouncingClient.ts";
import type { Channel } from "../../src/connection/protocol.ts";

const state = vi.hoisted(() => ({ fail: false }));
vi.mock("three", async (importOriginal) => {
  const original = await importOriginal<typeof import("three")>();
  class FakeRenderer {
    domElement = document.createElement("canvas");
    constructor() {
      if (state.fail) {
        throw new Error("WebGL unavailable");
      }
    }
    setSize() {}
    render() {}
    dispose() {}
  }
  return { ...original, WebGLRenderer: FakeRenderer };
});
class FakeWorker {
  onmessage = null;
  onerror = null;
  postMessage() {}
  terminate() {}
}
/** 試験の途中で失敗しても、後の試験にパネル・購読を残さないように afterEach で手放す。 */
let releaseAfterTest: (() => void) | undefined;
afterEach(() => {
  releaseAfterTest?.();
  releaseAfterTest = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  state.fail = false;
});

function makeContext(viewing: FoxgloveClient = new FoxgloveClient({ url: "" })) {
  const topicStore = new TopicStore();
  return {
    connections: { viewing, writing: null },
    topicStore,
    diagnosticsStore: new DiagnosticsStore(),
    channelBinding: bindClientToTopicStore(viewing, topicStore),
    writeGate: new WriteGate(),
  };
}

it("WebGL が作れない場合に理由を表示する", () => {
  const context = makeContext();
  const container = document.createElement("div");
  state.fail = true;
  const release = mountPanel(container, context);
  expect(container.textContent).toContain("3D を描けません");
  release();
  context.channelBinding.dispose();
});

it("保存済みの静的 TF を読み、オーバーレイを開き直した場面へ付け直す", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const decoder = createChannelDecoder({ encoding: "cdr", schema: fixtures.tfMessage.schema });
  if (!decoder.isDecodable) {
    throw new Error(decoder.reason);
  }
  const value = decoder.decode(Uint8Array.from(Buffer.from(fixtures.tfMessage.hex, "hex")));
  context.topicStore.put(topicNames.staticTransform, value, 0n);
  const container = document.createElement("div");
  const overlay = new Object3D();
  const removeOverlay = addOverlay(overlay);
  const release = mountPanel(container, context);
  expect([...container.querySelectorAll("option")].map((option) => option.value)).toContain("odom");
  expect(getRobotPoseInMap().isAvailable).toBe(true);
  const previousParent = overlay.parent;
  release();
  expect(overlay.parent).toBeNull();
  expect(getRobotPoseInMap().isAvailable).toBe(false);
  const releaseAgain = mountPanel(container, context);
  expect(overlay.parent).not.toBeNull();
  expect(overlay.parent).not.toBe(previousParent);
  releaseAgain();
  removeOverlay();
  context.channelBinding.dispose();
});

function findSwitch(container: HTMLElement, labelPrefix: string): HTMLInputElement {
  const checkbox = [...container.querySelectorAll("label")].find((label) => label.textContent.startsWith(labelPrefix))?.querySelector("input");
  if (!checkbox) throw new Error(`${labelPrefix} のスイッチが無い`);
  return checkbox;
}

it("マウント直後に走行デバッグ・障害物・不明セルが ON で、必要なトピックを購読している（ユーザー決定 2026-12-03）", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const viewingSubscribe = vi.spyOn(context.connections.viewing, "subscribeToTopic");
  const container = document.createElement("div");
  const release = mountPanel(container, context);

  expect(findSwitch(container, "走行デバッグを表示").checked).toBe(true);
  expect(findSwitch(container, "障害物を表示").checked).toBe(true);
  expect(findSwitch(container, "不明セルを表示").checked).toBe(true);
  expect(findSwitch(container, "velodyne を表示").checked).toBe(false);
  const subscribed = viewingSubscribe.mock.calls.map(([topic]) => topic);
  for (const topic of [
    topicNames.localGrid, topicNames.obstacleStatus,
    topicNames.navigationPose, topicNames.commandVelocity, topicNames.rawCommandVelocity, topicNames.followStatus, topicNames.arcCandidates,
  ]) {
    expect(subscribed).toContain(topic);
  }
  expect(container.querySelector<HTMLElement>(".navigation-debug-text")?.hidden).toBe(false);
  release();
  context.channelBinding.dispose();
});

it("3 つを OFF にすると購読を外し、ON に戻すと再び購読する", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const releaseTopic = vi.fn();
  const viewingSubscribe = vi.spyOn(context.connections.viewing, "subscribeToTopic").mockReturnValue(releaseTopic);
  const container = document.createElement("div");
  const release = mountPanel(container, context);
  const navigationDebug = findSwitch(container, "走行デバッグを表示");
  const obstacle = findSwitch(container, "障害物を表示");
  const toggledTopicCount = 2 + 6; // 障害物（local_grid・obstacle status）と走行デバッグ（6 トピック）
  const subscribedCountAtMount = viewingSubscribe.mock.calls.length;

  navigationDebug.checked = false;
  navigationDebug.dispatchEvent(new Event("change"));
  obstacle.checked = false;
  obstacle.dispatchEvent(new Event("change"));
  expect(releaseTopic).toHaveBeenCalledTimes(toggledTopicCount);
  expect(container.querySelector<HTMLElement>(".navigation-debug-text")?.hidden).toBe(true);

  navigationDebug.checked = true;
  navigationDebug.dispatchEvent(new Event("change"));
  obstacle.checked = true;
  obstacle.dispatchEvent(new Event("change"));
  expect(viewingSubscribe).toHaveBeenCalledTimes(subscribedCountAtMount + toggledTopicCount);
  release();
  context.channelBinding.dispose();
});

it("走行デバッグは閲覧用の接続だけで購読し、値を文字で出し、書き込み用の接続には何も送らない", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const writing = new FoxgloveClient({ url: "" });
  const writingSubscribe = vi.spyOn(writing, "subscribeToTopic");
  const writingCall = vi.spyOn(writing, "callService");
  const viewingSubscribe = vi.spyOn(context.connections.viewing, "subscribeToTopic");
  const container = document.createElement("div");
  const release = mountPanel(container, { ...context, connections: { viewing: context.connections.viewing, writing } });
  const checkbox = findSwitch(container, "走行デバッグを表示");

  context.topicStore.put(topicNames.followStatus, {
    state: 4, active_layer: 1, path_deviation_m: 0.1, remaining_distance_m: 2, commanded_linear_mps: 0, commanded_angular_rps: 0.8, is_stuck: false,
  }, 0n);
  context.topicStore.put(topicNames.commandVelocity, { linear: { x: 0, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0.8 } }, 0n);

  const subscribed = viewingSubscribe.mock.calls.map(([topic]) => topic);
  for (const topic of [topicNames.navigationPose, topicNames.commandVelocity, topicNames.rawCommandVelocity, topicNames.followStatus, topicNames.obstacleStatus, topicNames.arcCandidates]) {
    expect(subscribed).toContain(topic);
  }
  const text = container.querySelector(".navigation-debug-text")?.textContent ?? "";
  expect(text).toContain("追従: BLOCKED (4) / 層 LAYER_AVOID (1)");
  expect(text).toContain("（その場旋回）");
  expect(writingSubscribe).not.toHaveBeenCalled();
  expect(writingCall).not.toHaveBeenCalled();

  checkbox.checked = false;
  checkbox.dispatchEvent(new Event("change"));
  expect(container.querySelector<HTMLElement>(".navigation-debug-text")?.hidden).toBe(true);
  release();
  context.channelBinding.dispose();
});

it("ゲームパッドの waypoint は既定で ON で閲覧用の接続だけで購読し、OFF で購読を外し、書き込み用の接続には何も送らない（Issue #33）", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const writing = new FoxgloveClient({ url: "" });
  const writingSubscribe = vi.spyOn(writing, "subscribeToTopic");
  const writingCall = vi.spyOn(writing, "callService");
  const releaseTopic = vi.fn();
  const viewingSubscribe = vi.spyOn(context.connections.viewing, "subscribeToTopic").mockReturnValue(releaseTopic);
  const container = document.createElement("div");
  const release = mountPanel(container, { ...context, connections: { viewing: context.connections.viewing, writing } });
  const gamepadWaypoints = findSwitch(container, "ゲームパッドの waypoint を表示");

  expect(gamepadWaypoints.checked).toBe(true);
  expect(viewingSubscribe.mock.calls.map(([topic]) => topic)).toContain(topicNames.gamepadWaypoints);
  const subscribedCountAtMount = viewingSubscribe.mock.calls.length;
  const releasedCountAtMount = releaseTopic.mock.calls.length;

  gamepadWaypoints.checked = false;
  gamepadWaypoints.dispatchEvent(new Event("change"));
  expect(releaseTopic).toHaveBeenCalledTimes(releasedCountAtMount + 1);

  gamepadWaypoints.checked = true;
  gamepadWaypoints.dispatchEvent(new Event("change"));
  expect(viewingSubscribe).toHaveBeenCalledTimes(subscribedCountAtMount + 1);
  expect(viewingSubscribe.mock.calls.at(-1)?.[0]).toBe(topicNames.gamepadWaypoints);
  expect(writingSubscribe).not.toHaveBeenCalled();
  expect(writingCall).not.toHaveBeenCalled();
  release();
  context.channelBinding.dispose();
});

it("ゲームパッドの waypoint の形式の警告は、有効な Path を表示中でも、続く再描画で消えない", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const container = document.createElement("div");
  const release = mountPanel(container, context);
  const header = { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" };
  const pose = { header, pose: { position: { x: 1, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } };

  context.topicStore.put(topicNames.gamepadWaypoints, { header, poses: [pose] }, 0n);
  context.topicStore.put(topicNames.gamepadWaypoints, { poses: "x" }, 0n);
  // 別のトピックでも再描画が走る。
  context.topicStore.put(topicNames.localizationOdometry, {}, 0n);

  expect(container.querySelector(".panel-3d > [role=status]")?.textContent).toContain("ゲームパッドの waypoint: 形式を読めません");
  release();
  context.channelBinding.dispose();
});

function findTopicInput(container: HTMLElement, labelPrefix: string): HTMLInputElement {
  const input = [...container.querySelectorAll("label")].find((label) => label.textContent.startsWith(labelPrefix))?.querySelector("input");
  if (!input) throw new Error(`${labelPrefix} の欄が無い`);
  return input;
}

it("点群・保存地図は /viewer/* を購読し、velodyne は ON で /viewer/velodyne_points を購読する（Issue #37）", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const viewingSubscribe = vi.spyOn(context.connections.viewing, "subscribeToTopic");
  const container = document.createElement("div");
  const release = mountPanel(container, context);
  const subscribedAtMount = viewingSubscribe.mock.calls.map(([topic]) => topic);

  expect(subscribedAtMount).toContain(topicNames.viewerAlignedScan);
  expect(subscribedAtMount).toContain(topicNames.viewerSavedMap);
  for (const original of [topicNames.alignedScan, topicNames.savedMap, topicNames.velodynePoints, topicNames.viewerVelodynePoints]) {
    expect(subscribedAtMount).not.toContain(original);
  }

  const velodyne = findSwitch(container, "velodyne を表示");
  velodyne.checked = true;
  velodyne.dispatchEvent(new Event("change"));
  expect(viewingSubscribe.mock.calls.at(-1)?.[0]).toBe(topicNames.viewerVelodynePoints);
  release();
  context.channelBinding.dispose();
});

it("欄で元のトピックを選ぶと、間引いたトピックの購読を外して元のトピックを購読する（Issue #37）", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const context = makeContext();
  const released: string[] = [];
  const viewingSubscribe = vi.spyOn(context.connections.viewing, "subscribeToTopic").mockImplementation((topic) => () => {
    released.push(topic);
  });
  const container = document.createElement("div");
  const release = mountPanel(container, context);
  const velodyne = findSwitch(container, "velodyne を表示");
  velodyne.checked = true;
  velodyne.dispatchEvent(new Event("change"));

  const changes = [
    { label: "点群 ", viewer: topicNames.viewerAlignedScan, original: topicNames.alignedScan },
    { label: "velodyne のトピック ", viewer: topicNames.viewerVelodynePoints, original: topicNames.velodynePoints },
    { label: "保存地図 ", viewer: topicNames.viewerSavedMap, original: topicNames.savedMap },
  ];
  for (const { label, viewer, original } of changes) {
    const input = findTopicInput(container, label);
    expect(input.value).toBe(viewer);
    input.value = original;
    input.dispatchEvent(new Event("change"));
    expect(released.at(-1)).toBe(viewer);
    expect(viewingSubscribe.mock.calls.at(-1)?.[0]).toBe(original);
  }

  // velodyne が OFF のときにトピックを変えても購読しない。
  velodyne.checked = false;
  velodyne.dispatchEvent(new Event("change"));
  const subscribedCount = viewingSubscribe.mock.calls.length;
  const velodyneInput = findTopicInput(container, "velodyne のトピック ");
  velodyneInput.value = topicNames.viewerVelodynePoints;
  velodyneInput.dispatchEvent(new Event("change"));
  expect(viewingSubscribe).toHaveBeenCalledTimes(subscribedCount);
  release();
  context.channelBinding.dispose();
});

function cloudChannel(id: number, topic: string): Channel {
  return { id, topic, encoding: "cdr", schemaName: "sensor_msgs/msg/PointCloud2", schema: "" };
}

function findMissingHint(container: HTMLElement, labelPrefix: string): HTMLElement {
  const label = [...container.querySelectorAll("label")].find((element) => element.textContent.startsWith(labelPrefix));
  const hint = label?.nextElementSibling;
  if (!(hint instanceof HTMLElement) || hint.textContent !== missingTopicHintText) throw new Error(`${labelPrefix} の一言が欄の後ろに無い`);
  return hint;
}

it("選んだトピックが出ていないときだけ、欄のそばに一言出す（チャネルが無い間は出さない）", () => {
  vi.stubGlobal("Worker", FakeWorker);
  const viewing = new ChannelAnnouncingClient();
  const context = makeContext(viewing);
  const container = document.createElement("div");
  const release = mountPanel(container, context);
  const pointCloudHint = findMissingHint(container, "点群 ");
  const velodyneHint = findMissingHint(container, "velodyne のトピック ");
  const mapHint = findMissingHint(container, "保存地図 ");

  // つなぐ前（チャネルが 1 つも無い）は、出ているか分からないので出さない。
  expect([pointCloudHint.hidden, velodyneHint.hidden, mapHint.hidden]).toEqual([true, true, true]);

  // 間引くノードが止まっていて、元のトピックだけが出ている。
  viewing.announceChannels([
    cloudChannel(1, topicNames.alignedScan),
    cloudChannel(2, topicNames.savedMap),
    cloudChannel(3, topicNames.velodynePoints),
  ]);
  expect(pointCloudHint.hidden).toBe(false);
  expect(mapHint.hidden).toBe(false);
  // velodyne は OFF なので購読せず、一言も出さない。
  expect(velodyneHint.hidden).toBe(true);

  const velodyne = findSwitch(container, "velodyne を表示");
  velodyne.checked = true;
  velodyne.dispatchEvent(new Event("change"));
  expect(velodyneHint.hidden).toBe(false);

  // 欄で元のトピックを選ぶと消える。
  const pointCloudInput = findTopicInput(container, "点群 ");
  pointCloudInput.value = topicNames.alignedScan;
  pointCloudInput.dispatchEvent(new Event("change"));
  expect(pointCloudHint.hidden).toBe(true);

  // 間引いたトピックが出てくると消える。
  viewing.announceChannels([
    cloudChannel(1, topicNames.alignedScan),
    cloudChannel(4, topicNames.viewerSavedMap),
    cloudChannel(5, topicNames.viewerVelodynePoints),
  ]);
  expect([pointCloudHint.hidden, velodyneHint.hidden, mapHint.hidden]).toEqual([true, true, true]);

  // 切れたら（チャネルが空）出さない。
  viewing.announceChannels([]);
  expect([pointCloudHint.hidden, velodyneHint.hidden, mapHint.hidden]).toEqual([true, true, true]);
  release();
  context.channelBinding.dispose();
});

it("点群・地図の点の大きさは、覚えた値で始まり、欄を変えるとすぐ変わる（Issue #45）", () => {
  vi.stubGlobal("Worker", FakeWorker);
  localStorage.setItem(storageKeys.mapPointSize, "0.3");
  const setPointSize = vi.spyOn(CloudLayer.prototype, "setPointSize");
  const context = makeContext();
  const container = document.createElement("div");
  const release = mountPanel(container, context);
  releaseAfterTest = () => {
    release();
    context.channelBinding.dispose();
  };
  const sizeInput = (text: string) => {
    const label = [...container.querySelectorAll("label")].find((candidate) => candidate.textContent.startsWith(text));
    const input = label?.querySelector("input");
    if (!input) throw new Error(`${text} の欄がありません`);
    return input;
  };

  expect(setPointSize.mock.calls.map(([size]) => size).sort()).toEqual([0.08, 0.08, 0.3]);
  setPointSize.mockClear();
  const cloudSize = sizeInput("点群の点の大きさ");
  cloudSize.value = "0.5";
  cloudSize.dispatchEvent(new Event("input"));
  expect(setPointSize.mock.calls.map(([size]) => size).sort()).toEqual([0.3, 0.5, 0.5]);
  expect(localStorage.getItem(storageKeys.pointSize)).toBe("0.5");
});
