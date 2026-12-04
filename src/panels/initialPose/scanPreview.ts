import { BufferAttribute, BufferGeometry, Matrix4, Points, PointsMaterial, Quaternion, Vector3, type Group } from "three";
import { cloudTopicChoices, frameNames, pointCloudLimits } from "../../config.ts";
import type { FoxgloveClient } from "../../connection/foxgloveClient.ts";
import type { PointCloudRequest, PointCloudResponse } from "../../decoding/worker.ts";
import { LatestWorker, type WorkerPort } from "../3d/latestWorker.ts";
import type { TransformLookup, TransformTree } from "../3d/transformTree.ts";

/** 重ねるスキャンの色（地図の高さの色と見分けやすいマゼンタ）と、点の大きさ（m）。 */
const scanColor = 0xff33cc;
const scanPointSizeMeters = 0.12;

export type ScanPreviewPose = { x: number; y: number; z: number; yawRadians: number };

export const scanPreviewTexts = {
  noTopic: `スキャンのトピック（${cloudTopicChoices.velodyne.join(" か ")}）が出ていません`,
  waiting: "スキャンを待っています",
  noYaw: "向きを決めると、その位置・向きに今のスキャンを重ねます",
  noTransform: (frame: string) => `スキャンの frame（${frame}）から ${frameNames.footprint} への TF がありません`,
  showing: (topic: string, base: string) => `今のスキャン（${topic}、マゼンタ）を、${base} が候補の位置・向きにあるとして重ねています`,
} as const;

/** 先に挙げたもの（間引いたビューア向け）から順に、出ているスキャンのトピックを選ぶ。 */
export function chooseScanTopic(advertisedTopics: ReadonlySet<string>): string | undefined {
  return cloudTopicChoices.velodyne.find((topic) => advertisedTopics.has(topic));
}

/** スキャンの点（センサーの座標）を map に置く変換。候補の姿勢（map から見た車体）× 車体から見たセンサー。 */
export function scanPoseMatrix(pose: ScanPreviewPose, sensorToBase: Pick<TransformLookup, "translation" | "rotation">): Matrix4 {
  const robotInMap = new Matrix4().compose(
    new Vector3(pose.x, pose.y, pose.z),
    new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), pose.yawRadians),
    new Vector3(1, 1, 1),
  );
  const sensorInBase = new Matrix4().compose(sensorToBase.translation, sensorToBase.rotation, new Vector3(1, 1, 1));
  return robotInMap.multiply(sensorInBase);
}

type ScanSource = Pick<FoxgloveClient, "channels" | "subscribeToTopic" | "on">;

function createDefaultWorker(): WorkerPort {
  return new Worker(new URL("../../decoding/worker.ts", import.meta.url), { type: "module" });
}

/**
 * 初期位置の候補の位置・向きに、今の LiDAR のスキャンを重ねる（Issue #48 の B）。
 * aligned_scan は今の推定で map に置いた点で、推定が無い・ずれているときには使えないので、velodyne（センサーの座標）を
 * base_footprint への静的な TF で車体の座標にして置く。点は届いたときに 1 回だけ geometry に入れ、候補が動いたら変換だけ変える。
 * 有効な間だけ購読する（帯域を使わない）。
 */
export function createScanPreview(options: {
  client: ScanSource;
  transformTree: TransformTree;
  /** map 座標で置かれるオーバーレイ（3D の addOverlay で足したもの）。 */
  overlay: Group;
  onStatus: (text: string) => void;
  createWorker?: () => WorkerPort;
}) {
  const geometry = new BufferGeometry();
  const material = new PointsMaterial({ color: scanColor, size: scanPointSizeMeters });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.matrixAutoUpdate = false;
  points.visible = false;
  options.overlay.add(points);
  let isActive = false;
  let pose: ScanPreviewPose | undefined;
  let frame = "";
  let topic: string | undefined;
  let releaseTopic: (() => void) | undefined;
  let worker: LatestWorker | undefined;
  let lastStatus: string | undefined;

  const report = (text: string) => {
    if (text === lastStatus) return;
    lastStatus = text;
    options.onStatus(text);
  };
  /** 置けるなら置き、画面に出す文を返す。 */
  const placeAndDescribe = (): string => {
    points.visible = false;
    if (!isActive) return "";
    if (topic === undefined) return scanPreviewTexts.noTopic;
    if (pose === undefined) return scanPreviewTexts.noYaw;
    if (frame === "") return scanPreviewTexts.waiting;
    const footprint = options.transformTree.lookup(frame, frameNames.footprint);
    const sensorToBase = footprint ?? options.transformTree.lookup(frame, frameNames.robot);
    if (!sensorToBase) return scanPreviewTexts.noTransform(frame);
    points.matrix.copy(scanPoseMatrix(pose, sensorToBase));
    points.matrixWorldNeedsUpdate = true;
    points.visible = true;
    return scanPreviewTexts.showing(topic, footprint ? frameNames.footprint : frameNames.robot);
  };
  const place = () => {
    report(placeAndDescribe());
  };
  const onResult = (response: PointCloudResponse) => {
    if (!isActive) return;
    if ("error" in response) {
      report(`スキャン: ${response.error}`);
      return;
    }
    geometry.setAttribute("position", new BufferAttribute(response.result.points, 3));
    geometry.setDrawRange(0, response.result.count);
    frame = response.frame;
    place();
  };
  const startWorker = () => {
    worker?.dispose();
    try {
      worker = new LatestWorker((options.createWorker ?? createDefaultWorker)(), onResult, (message) => { report(`スキャン: Worker の失敗: ${message}`); });
    } catch (error) {
      worker = undefined;
      report(`スキャン: Worker を作れません: ${String(error)}`);
    }
  };
  const chooseTopic = () => {
    const next = isActive ? chooseScanTopic(new Set([...options.client.channels.values()].map((channel) => channel.topic))) : undefined;
    if (next === topic) return;
    releaseTopic?.();
    releaseTopic = next === undefined ? undefined : options.client.subscribeToTopic(next);
    topic = next;
    frame = "";
    place();
  };
  const releaseChannels = options.client.on("channelsChanged", chooseTopic);
  const releaseMessages = options.client.on("message", (message) => {
    if (!isActive || message.topic !== topic || !worker) return;
    const channel = options.client.channels.get(message.channelId);
    if (!channel || channel.schemaName !== "sensor_msgs/msg/PointCloud2") return;
    const request: PointCloudRequest = { channel, payload: message.payload, maximumPoints: pointCloudLimits.defaultMaximumPoints };
    worker.submit(request);
  });

  return {
    /** 初期位置のモードの間だけ有効にする。 */
    setActive(next: boolean): void {
      if (isActive === next) return;
      isActive = next;
      if (next) startWorker();
      else {
        worker?.dispose();
        worker = undefined;
      }
      chooseTopic();
      place();
    },
    /** 候補の位置・向き。向きが無い・入力が不正なら undefined。 */
    setPose(next: ScanPreviewPose | undefined): void {
      pose = next;
      place();
    },
    /** TF が後から届いたときに置き直す。 */
    refresh(): void {
      place();
    },
    dispose(): void {
      releaseChannels();
      releaseMessages();
      releaseTopic?.();
      worker?.dispose();
      points.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}

export type ScanPreview = ReturnType<typeof createScanPreview>;
