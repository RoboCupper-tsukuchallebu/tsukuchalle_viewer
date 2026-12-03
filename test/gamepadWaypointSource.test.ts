import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { topicNames } from "../src/config.ts";
import { acquireGamepadWaypointSource } from "../src/control/gamepadWaypointSource.ts";
import { TopicStore } from "../src/store/topicStore.ts";
import { ChannelAnnouncingClient, pathChannel } from "./support/channelAnnouncingClient.ts";

const topic = topicNames.gamepadWaypoints;
let client: ChannelAnnouncingClient;
let topicStore: TopicStore;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  client = new ChannelAnnouncingClient();
  topicStore = new TopicStore();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("取得元の値の寿命", () => {
  it("ストアに残っている古い値は使わず、購読してから届いた値だけを持つ（受信時刻つき）", () => {
    topicStore.put(topic, { stale: true }, 0n);
    const source = acquireGamepadWaypointSource(client, topicStore);
    expect(source.snapshot().latest).toBeUndefined();

    vi.setSystemTime(1_005_000);
    topicStore.put(topic, { fresh: true }, 0n);

    expect(source.snapshot().latest).toEqual({ value: { fresh: true }, receivedAtMs: 1_005_000 });
    source.release();
  });

  it("参照が複数あっても wire の購読は 1 回で、最後の参照を放すまで続く", () => {
    const subscribe = vi.spyOn(client, "subscribeToTopic");
    const first = acquireGamepadWaypointSource(client, topicStore);
    const second = acquireGamepadWaypointSource(client, topicStore);
    expect(subscribe).toHaveBeenCalledTimes(1);

    first.release();
    expect(client.isSubscribedToTopic(topic)).toBe(true);
    second.release();
    expect(client.isSubscribedToTopic(topic)).toBe(false);
  });

  it("最後の参照を放すと値を捨てる。取り直した取得元は、ストアに値が残っていても未受信から始まる", () => {
    const first = acquireGamepadWaypointSource(client, topicStore);
    topicStore.put(topic, { old: true }, 0n);
    first.release();

    const second = acquireGamepadWaypointSource(client, topicStore);

    expect(second.snapshot().latest).toBeUndefined();
    second.release();
  });

  it("片方の参照を放しても、もう片方が持つ値は残る", () => {
    const first = acquireGamepadWaypointSource(client, topicStore);
    const second = acquireGamepadWaypointSource(client, topicStore);
    topicStore.put(topic, { kept: true }, 0n);

    first.release();

    expect(second.snapshot().latest?.value).toEqual({ kept: true });
    second.release();
  });

  it("購読者に、値が届いたことを知らせる。購読を外せば知らせない", () => {
    const source = acquireGamepadWaypointSource(client, topicStore);
    const listener = vi.fn();
    const stopListening = source.subscribe(listener);

    topicStore.put(topic, {}, 0n);
    stopListening();
    topicStore.put(topic, {}, 0n);

    expect(listener).toHaveBeenCalledTimes(1);
    source.release();
  });
});

describe("サービスが止まる・つなぎ直す", () => {
  it("channel が unadvertise されると、値を捨て、止まっているとして知らせる", () => {
    client.announceChannels([pathChannel(5)]);
    const source = acquireGamepadWaypointSource(client, topicStore);
    topicStore.put(topic, { alive: true }, 0n);
    const listener = vi.fn();
    source.subscribe(listener);
    expect(source.snapshot().isServiceStopped).toBe(false);

    client.announceChannels([]);

    expect(source.snapshot()).toEqual({ isServiceStopped: true, latest: undefined });
    expect(listener).toHaveBeenCalledTimes(1);
    source.release();
  });

  it("再び advertise されても、再送が届くまで値は無い。届けば戻る", () => {
    client.announceChannels([pathChannel(5)]);
    const source = acquireGamepadWaypointSource(client, topicStore);
    topicStore.put(topic, { before: true }, 0n);
    client.announceChannels([]);

    client.announceChannels([pathChannel(5)]);
    expect(source.snapshot()).toEqual({ isServiceStopped: false, latest: undefined });
    topicStore.put(topic, { after: true }, 0n);

    expect(source.snapshot().latest?.value).toEqual({ after: true });
    source.release();
  });

  it("別の channel id で advertise し直されたとき（wire の購読が始まり直す）は、古い値を捨てる", () => {
    client.announceChannels([pathChannel(5)]);
    const source = acquireGamepadWaypointSource(client, topicStore);
    topicStore.put(topic, { old: true }, 0n);

    client.announceChannels([pathChannel(9)]);

    expect(source.snapshot().latest).toBeUndefined();
    source.release();
  });

  it("同じ channel のまま、他のトピックの advertise で channelsChanged が出ても、値は捨てない", () => {
    client.announceChannels([pathChannel(5)]);
    const source = acquireGamepadWaypointSource(client, topicStore);
    topicStore.put(topic, { kept: true }, 0n);

    client.announceChannels([pathChannel(5), pathChannel(6, "/other")]);

    expect(source.snapshot().latest?.value).toEqual({ kept: true });
    source.release();
  });

  it("取得元を作った時点で既に advertise されていれば、止まっているとは扱わない", () => {
    client.announceChannels([pathChannel(5)]);
    const source = acquireGamepadWaypointSource(client, topicStore);
    expect(source.snapshot().isServiceStopped).toBe(false);
    source.release();
  });
});
