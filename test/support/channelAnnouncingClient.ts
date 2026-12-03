import { FoxgloveClient } from "../../src/connection/foxgloveClient.ts";
import type { Channel } from "../../src/connection/protocol.ts";

/** advertise・unadvertise・切断で channelsChanged が出たときの動きを、サーバーなしで再現する試験用の接続。 */
export class ChannelAnnouncingClient extends FoxgloveClient {
  #announced: ReadonlyMap<number, Channel> = new Map();

  constructor() {
    super({ url: "" });
  }

  override get channels(): ReadonlyMap<number, Channel> {
    return this.#announced;
  }

  /** 今 advertise されているチャネルをこれだけにして、channelsChanged を出す（空なら unadvertise・切断と同じ）。 */
  announceChannels(channels: readonly Channel[]): void {
    this.#announced = new Map(channels.map((channel) => [channel.id, channel]));
    this.emit("channelsChanged", this.#announced);
  }
}

export function pathChannel(id: number, topic = "/lightnav/gamepad_waypoints"): Channel {
  return { id, topic, encoding: "json", schemaName: "nav_msgs/msg/Path", schema: "" };
}
