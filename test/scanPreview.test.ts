// @vitest-environment happy-dom
import { Group, Quaternion, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { TopicMessage } from "../src/connection/foxgloveClient.ts";
import type { Channel } from "../src/connection/protocol.ts";
import type { PointCloudRequest, PointCloudResponse } from "../src/decoding/worker.ts";
import type { WorkerPort } from "../src/panels/3d/latestWorker.ts";
import { TransformTree } from "../src/panels/3d/transformTree.ts";
import { chooseScanTopic, createScanPreview, scanPoseMatrix, scanPreviewTexts, type ScanPreview } from "../src/panels/initialPose/scanPreview.ts";

describe("スキャンを置く変換", () => {
  test("候補の姿勢 × 車体から見たセンサー。センサーの前方 1 m の点は、候補の向きの前方に来る", () => {
    const sensorToBase = { translation: new Vector3(0.5, 0, 1), rotation: new Quaternion() };

    const matrix = scanPoseMatrix({ x: 10, y: 20, z: 3, yawRadians: Math.PI / 2 }, sensorToBase);
    const point = new Vector3(1, 0, 0).applyMatrix4(matrix);

    expect(point.x).toBeCloseTo(10, 6);
    expect(point.y).toBeCloseTo(21.5, 6);
    expect(point.z).toBeCloseTo(4, 6);
  });

  test("間引いたビューア向けのトピックを先に選び、無ければ元の velodyne", () => {
    expect(chooseScanTopic(new Set(["/viewer/velodyne_points", "/velodyne_points"]))).toBe("/viewer/velodyne_points");
    expect(chooseScanTopic(new Set(["/velodyne_points"]))).toBe("/velodyne_points");
    expect(chooseScanTopic(new Set(["/other"]))).toBeUndefined();
  });
});

class FakeClient {
  channels = new Map<number, Channel>();
  subscribed: string[] = [];
  released: string[] = [];
  #listeners = new Map<string, Set<(payload: never) => void>>();
  on(name: string, listener: (payload: never) => void): () => void {
    const listeners = this.#listeners.get(name) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(name, listeners);
    return () => { listeners.delete(listener); };
  }
  emit(name: string, payload: unknown): void {
    this.#listeners.get(name)?.forEach((listener) => { (listener as (value: unknown) => void)(payload); });
  }
  subscribeToTopic(topic: string): () => void {
    this.subscribed.push(topic);
    return () => { this.released.push(topic); };
  }
  advertise(topic: string): void {
    this.channels.set(this.channels.size + 1, { id: this.channels.size + 1, topic, encoding: "cdr", schemaName: "sensor_msgs/msg/PointCloud2", schema: "", schemaEncoding: "ros2msg" });
    this.emit("channelsChanged", this.channels);
  }
}

class FakeWorker implements WorkerPort {
  onmessage: ((event: MessageEvent<PointCloudResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  requests: PointCloudRequest[] = [];
  postMessage(message: PointCloudRequest): void {
    this.requests.push(message);
  }
  respond(frame: string, coordinates: number[]): void {
    const points = new Float32Array(coordinates);
    const response: PointCloudResponse = { frame, result: { points, colors: new Float32Array(coordinates.length), count: coordinates.length / 3, minimumZ: 0, maximumZ: 0 } };
    this.onmessage?.({ data: response } as MessageEvent<PointCloudResponse>);
  }
  terminate(): void {}
}

let client: FakeClient;
let worker: FakeWorker;
let overlay: Group;
let tree: TransformTree;
let statuses: string[];
let preview: ScanPreview;

function scanPoints() {
  const points = overlay.children[0];
  if (!points) throw new Error("スキャンの点が無い");
  return points;
}

beforeEach(() => {
  client = new FakeClient();
  worker = new FakeWorker();
  overlay = new Group();
  tree = new TransformTree();
  statuses = [];
  preview = createScanPreview({
    client: client, transformTree: tree, overlay, onStatus: (text) => { statuses.push(text); }, createWorker: () => worker,
  });
});

afterEach(() => {
  preview.dispose();
});

function deliverScan(): void {
  const channel = client.channels.get(1);
  if (!channel) throw new Error("チャネルが無い");
  const message: TopicMessage = { topic: channel.topic, channelId: channel.id, logTimeNanoseconds: 0n, payload: new Uint8Array([1]) };
  client.emit("message", message);
  worker.respond("velodyne", [1, 0, 0]);
}

describe("候補の位置・向きにスキャンを重ねる", () => {
  test("有効にするまでは購読しない。有効にすると出ているトピックを購読し、無効で手放す", () => {
    client.advertise("/viewer/velodyne_points");
    expect(client.subscribed).toEqual([]);

    preview.setActive(true);
    expect(client.subscribed).toEqual(["/viewer/velodyne_points"]);

    preview.setActive(false);
    expect(client.released).toEqual(["/viewer/velodyne_points"]);
    expect(statuses.at(-1)).toBe("");
  });

  test("トピックが出ていなければそう出し、後から出たら購読する", () => {
    preview.setActive(true);
    expect(statuses.at(-1)).toBe(scanPreviewTexts.noTopic);

    client.advertise("/velodyne_points");

    expect(client.subscribed).toEqual(["/velodyne_points"]);
  });

  test("スキャンと TF と向きがそろったら、候補の位置・向きに置き、候補を動かすと変換だけ変わる", () => {
    tree.update({ transforms: [{ header: { frame_id: "base_footprint" }, child_frame_id: "velodyne", transform: { translation: { x: 0, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }] }, true, 0);
    client.advertise("/viewer/velodyne_points");
    preview.setActive(true);
    preview.setPose({ x: 5, y: 6, z: 2, yawRadians: 0 });
    deliverScan();

    expect(scanPoints().visible).toBe(true);
    expect(new Vector3(1, 0, 0).applyMatrix4(scanPoints().matrix).toArray()).toEqual([6, 6, 3]);
    expect(statuses.at(-1)).toContain("/viewer/velodyne_points");

    preview.setPose({ x: 5, y: 6, z: 2, yawRadians: Math.PI });
    const moved = new Vector3(1, 0, 0).applyMatrix4(scanPoints().matrix);
    expect(moved.x).toBeCloseTo(4, 6);
    expect(worker.requests).toHaveLength(1);
  });

  test("向きが無ければ重ねず、その旨を出す", () => {
    client.advertise("/viewer/velodyne_points");
    preview.setActive(true);
    deliverScan();

    preview.setPose(undefined);

    expect(scanPoints().visible).toBe(false);
    expect(statuses.at(-1)).toBe(scanPreviewTexts.noYaw);
  });

  test("センサーから車体への TF が無ければ重ねず、理由を出す", () => {
    client.advertise("/viewer/velodyne_points");
    preview.setActive(true);
    preview.setPose({ x: 0, y: 0, z: 0, yawRadians: 0 });
    deliverScan();

    expect(scanPoints().visible).toBe(false);
    expect(statuses.at(-1)).toBe(scanPreviewTexts.noTransform("velodyne"));
  });
});
