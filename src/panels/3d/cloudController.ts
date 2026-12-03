import type { Scene } from "three";
import { pointCloudLimits } from "../../config.ts";
import type { PanelContext } from "../../layout/panelContext.ts";
import type { CloudLayer } from "./cloudLayer.ts";
import { clampMaximumPoints, type ControlsForm } from "./controlsForm.ts";
import { createCloudWorkers } from "./cloudWorkers.ts";
import { bindCloudSubscriptions } from "./cloudSubscriptions.ts";
import { type CloudLayerId } from "./layers.ts";

/** 画面の欄で選んだ点群のトピック。velodyne はスイッチが OFF なら undefined。 */
export interface SelectedCloudTopics {
  pointCloud: string;
  savedMap: string;
  velodyne: string | undefined;
}

/** 同じトピックが 2 つの欄にあるときは、点群・保存地図・velodyne の順に 1 つだけ選ぶ。 */
export function topicToCloudLayerId(topic: string, selected: SelectedCloudTopics): CloudLayerId | undefined {
  if (topic === selected.pointCloud) {
    return "pointCloud";
  }
  if (topic === selected.savedMap) {
    return "savedMap";
  }
  if (topic === selected.velodyne) {
    return "velodyne";
  }
  return undefined;
}

function selectedCloudTopics(form: ControlsForm): SelectedCloudTopics {
  return {
    pointCloud: form.pointCloudInput.value,
    savedMap: form.mapInput.value,
    velodyne: form.velodyne.checked ? form.velodyneInput.value : undefined,
  };
}

export function createCloudController(
  scene: Scene,
  context: PanelContext,
  form: ControlsForm,
  report: (key: string, reason: string) => void,
  refresh: () => void,
): { layers: Map<CloudLayerId, CloudLayer>; dispose: () => void } {
  const { layers, workers, startWorker, dispose } = createCloudWorkers(scene, form, report, refresh);
  const releaseSubscriptions = bindCloudSubscriptions(context, form, layers, startWorker);
  const client = context.connections.viewing;
  const releaseMessages = client.on("message", (message) => {
    const channel = client.channels.get(message.channelId);
    if (!channel || channel.schemaName !== "sensor_msgs/msg/PointCloud2") {
      return;
    }
    const id = topicToCloudLayerId(message.topic, selectedCloudTopics(form));
    if (!id) {
      return;
    }
    const fallback =
      id === "savedMap" ? pointCloudLimits.savedMapMaximumPoints : pointCloudLimits.defaultMaximumPoints;
    const text = id === "savedMap" ? form.mapLimit.value : form.limit.value;
    const maximumPoints = clampMaximumPoints(text, fallback, pointCloudLimits.savedMapMaximumPoints);
    workers.get(id)?.submit({ channel, payload: message.payload, maximumPoints });
  });
  return {
    layers,
    dispose() {
      releaseSubscriptions();
      releaseMessages();
      dispose();
    },
  };
}
