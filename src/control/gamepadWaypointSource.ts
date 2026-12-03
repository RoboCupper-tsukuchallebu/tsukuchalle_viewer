// ゲームパッドで登録した waypoint（/lightnav/gamepad_waypoints）の取得元。3D の表示と Waypoints パネルの取り込みが共有する。
// 持つのは「今の wire 上の購読が始まってから届いた最後の値」と受信時刻だけ。topicStore に残っている古い値は使わない
// （取り消されたあとの値や、止まったサービスの値を、新しい値と見間違えないため）。
// 値を捨てるとき: 最後の参照を放したとき / channel が無くなったとき（unadvertise・切断） / channel が変わったとき（購読が始まり直す）。
// 購読は reliable + transient_local なので、購読し直すと最後の 1 通が再送される。
import { topicNames } from "../config.ts";
import type { FoxgloveClient } from "../connection/foxgloveClient.ts";
import type { Channel } from "../connection/protocol.ts";
import type { TopicStore } from "../store/topicStore.ts";

export type GamepadWaypointSnapshot = {
  /** channel が一度見えたあとで無くなった（サービスが止まった、または切断）。まだ一度も見えていないときは false（未受信と同じ扱い）。 */
  isServiceStopped: boolean;
  latest: { value: unknown; receivedAtMs: number } | undefined;
};

export type GamepadWaypointSource = {
  snapshot(): GamepadWaypointSnapshot;
  /** 値・サービスの状態が変わったときに呼ばれる。外す関数を返す。 */
  subscribe(listener: () => void): () => void;
  /** 参照を手放す（2 回呼んでも 1 回分）。最後の参照が無くなると、wire の購読を手放し、値を捨てる。 */
  release(): void;
};

type SharedCore = {
  referenceCount: number;
  state: GamepadWaypointSnapshot;
  currentChannelId: number | undefined;
  listeners: Set<() => void>;
  stop: () => void;
};

/** 接続（閲覧用）ごとに 1 つ。3D と Waypoints パネルは同じ接続を使うので、同じ取得元を共有する。 */
const sharedCores = new WeakMap<FoxgloveClient, SharedCore>();
const topic = topicNames.gamepadWaypoints;

function findChannelId(channels: ReadonlyMap<number, Channel>): number | undefined {
  return [...channels.values()].find((channel) => channel.topic === topic)?.id;
}

function createCore(client: FoxgloveClient, topicStore: TopicStore): SharedCore {
  const core: SharedCore = {
    referenceCount: 0,
    state: { isServiceStopped: false, latest: undefined },
    currentChannelId: findChannelId(client.channels),
    listeners: new Set(),
    stop: () => undefined,
  };
  const notify = () => { [...core.listeners].forEach((listener) => { listener(); }); };
  const releaseWire = client.subscribeToTopic(topic);
  const stopStore = topicStore.subscribe(topic, (entry) => {
    core.state = { ...core.state, latest: { value: entry.value, receivedAtMs: entry.receivedAtMs } };
    notify();
  });
  const stopChannels = client.on("channelsChanged", (channels) => {
    const nextChannelId = findChannelId(channels);
    if (nextChannelId === core.currentChannelId) return;
    core.currentChannelId = nextChannelId;
    core.state = { isServiceStopped: nextChannelId === undefined, latest: undefined };
    notify();
  });
  core.stop = () => {
    stopChannels();
    stopStore();
    releaseWire();
    core.listeners.clear();
  };
  return core;
}

export function acquireGamepadWaypointSource(client: FoxgloveClient, topicStore: TopicStore): GamepadWaypointSource {
  const core = sharedCores.get(client) ?? createCore(client, topicStore);
  sharedCores.set(client, core);
  core.referenceCount += 1;
  const ownListeners = new Set<() => void>();
  let isReleased = false;
  return {
    snapshot: () => core.state,
    subscribe: (listener) => {
      ownListeners.add(listener);
      core.listeners.add(listener);
      return () => {
        ownListeners.delete(listener);
        core.listeners.delete(listener);
      };
    },
    release: () => {
      if (isReleased) return;
      isReleased = true;
      ownListeners.forEach((listener) => { core.listeners.delete(listener); });
      core.referenceCount -= 1;
      if (core.referenceCount > 0) return;
      core.stop();
      sharedCores.delete(client);
    },
  };
}
