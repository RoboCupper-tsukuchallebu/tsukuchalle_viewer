import type { PanelContext } from "../../layout/panelContext.ts";
import type { CloudLayer } from "./cloudLayer.ts";
import type { ControlsForm } from "./controlsForm.ts";
import type { CloudLayerId } from "./layers.ts";
import { bindMissingTopicHints } from "./missingTopicHints.ts";

export function bindCloudSubscriptions(
  context: PanelContext,
  form: ControlsForm,
  layers: Map<CloudLayerId, CloudLayer>,
  startWorker: (id: CloudLayerId, layer: CloudLayer) => void,
): () => void {
  const client = context.connections.viewing;
  /** トピックを変えたら、前のトピックの点群を消し、届いている途中の処理を捨てる。 */
  const resetLayer = (id: CloudLayerId) => {
    const layer = layers.get(id);
    if (!layer) return;
    layer.object.visible = false;
    layer.frame = "";
    startWorker(id, layer);
  };
  let releasePointCloud = client.subscribeToTopic(form.pointCloudInput.value);
  form.pointCloudInput.onchange = () => {
    releasePointCloud();
    releasePointCloud = client.subscribeToTopic(form.pointCloudInput.value);
    resetLayer("pointCloud");
  };
  let releaseMap = client.subscribeToTopic(form.mapInput.value);
  form.mapInput.onchange = () => {
    releaseMap();
    releaseMap = client.subscribeToTopic(form.mapInput.value);
    resetLayer("savedMap");
  };
  let releaseVelodyne: (() => void) | undefined;
  const subscribeVelodyne = () => {
    releaseVelodyne?.();
    releaseVelodyne = form.velodyne.checked ? client.subscribeToTopic(form.velodyneInput.value) : undefined;
  };
  form.velodyne.onchange = () => {
    subscribeVelodyne();
    const layer = layers.get("velodyne");
    if (layer && !form.velodyne.checked) {
      layer.object.visible = false;
      layer.frame = "";
    }
  };
  form.velodyneInput.onchange = () => {
    if (!form.velodyne.checked) return;
    subscribeVelodyne();
    resetLayer("velodyne");
  };
  const releaseMissingHints = bindMissingTopicHints(client, form);
  return () => {
    releaseMissingHints();
    releasePointCloud();
    releaseMap();
    releaseVelodyne?.();
  };
}
