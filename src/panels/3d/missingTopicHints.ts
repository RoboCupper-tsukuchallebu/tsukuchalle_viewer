import type { FoxgloveClient } from "../../connection/foxgloveClient.ts";
import type { ControlsForm } from "./controlsForm.ts";

/**
 * 点群・velodyne・保存地図の欄で選んだトピックが bridge に出ていないとき、欄のそばに一言出す。
 * subscribeToTopic は出ていないトピックでも待ち続けるので、何も出さないと空の画面になるだけで気づけない。
 * チャネルが 1 つも無いとき（つなぐ前・切れたとき・advertise を待っているとき）は、出ているかどうか分からないので出さない。
 * velodyne はスイッチが OFF なら購読しないので出さない。
 */
export function bindMissingTopicHints(client: FoxgloveClient, form: ControlsForm): () => void {
  const fields = [
    { input: form.pointCloudInput, hint: form.missingTopicHints.pointCloud, isWanted: () => true },
    { input: form.velodyneInput, hint: form.missingTopicHints.velodyne, isWanted: () => form.velodyne.checked },
    { input: form.mapInput, hint: form.missingTopicHints.savedMap, isWanted: () => true },
  ];
  const update = () => {
    const advertisedTopics = new Set([...client.channels.values()].map((channel) => channel.topic));
    for (const { input, hint, isWanted } of fields) {
      hint.hidden = advertisedTopics.size === 0 || !isWanted() || advertisedTopics.has(input.value);
    }
  };
  const inputs = [form.pointCloudInput, form.velodyneInput, form.mapInput, form.velodyne];
  for (const input of inputs) input.addEventListener("change", update);
  const releaseChannels = client.on("channelsChanged", update);
  update();
  return () => {
    releaseChannels();
    for (const input of inputs) input.removeEventListener("change", update);
  };
}
