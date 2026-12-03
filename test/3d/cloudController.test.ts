import { expect, it } from "vitest";
import { cloudTopicChoices, defaultPointCloud, topicNames } from "../../src/config.ts";
import { topicToCloudLayerId } from "../../src/panels/3d/cloudController.ts";

const viewerTopics = {
  pointCloud: topicNames.viewerAlignedScan,
  savedMap: topicNames.viewerSavedMap,
  velodyne: topicNames.viewerVelodynePoints,
};

it("既定の点群・velodyne・保存地図は、ボクセルで間引いた /viewer/* のトピック（description Issue #17）", () => {
  expect(defaultPointCloud).toBe("/viewer/aligned_scan");
  expect(cloudTopicChoices.pointCloud).toEqual(["/viewer/aligned_scan", "/lightnav/localization/aligned_scan"]);
  expect(cloudTopicChoices.velodyne).toEqual(["/viewer/velodyne_points", "/velodyne_points"]);
  expect(cloudTopicChoices.savedMap).toEqual(["/viewer/map_cloud", "/lightnav/localization/map_cloud"]);
});

it("画面で選んだトピックとスイッチに応じて点群の ID を選ぶ", () => {
  expect(topicToCloudLayerId(topicNames.viewerAlignedScan, viewerTopics)).toBe("pointCloud");
  expect(topicToCloudLayerId(topicNames.viewerSavedMap, viewerTopics)).toBe("savedMap");
  expect(topicToCloudLayerId(topicNames.viewerVelodynePoints, viewerTopics)).toBe("velodyne");
  expect(topicToCloudLayerId(topicNames.viewerVelodynePoints, { ...viewerTopics, velodyne: undefined })).toBeUndefined();
  expect(topicToCloudLayerId("/other", viewerTopics)).toBeUndefined();
});

it("元のトピックを選んだら、元のトピックを表示し、間引いたトピックは表示しない", () => {
  const originalTopics = { pointCloud: topicNames.alignedScan, savedMap: topicNames.savedMap, velodyne: topicNames.velodynePoints };

  expect(topicToCloudLayerId(topicNames.alignedScan, originalTopics)).toBe("pointCloud");
  expect(topicToCloudLayerId(topicNames.savedMap, originalTopics)).toBe("savedMap");
  expect(topicToCloudLayerId(topicNames.velodynePoints, originalTopics)).toBe("velodyne");
  expect(topicToCloudLayerId(topicNames.viewerAlignedScan, originalTopics)).toBeUndefined();
  expect(topicToCloudLayerId(topicNames.viewerVelodynePoints, originalTopics)).toBeUndefined();
});

it("2 つの欄に同じトピックを入れたときは、点群・保存地図・velodyne の順に 1 つだけ選ぶ", () => {
  const sameTopic = topicNames.viewerAlignedScan;

  expect(topicToCloudLayerId(sameTopic, { pointCloud: sameTopic, savedMap: sameTopic, velodyne: sameTopic })).toBe("pointCloud");
  expect(topicToCloudLayerId(sameTopic, { ...viewerTopics, savedMap: sameTopic, velodyne: sameTopic })).toBe("pointCloud");
  expect(topicToCloudLayerId(topicNames.viewerSavedMap, { ...viewerTopics, velodyne: topicNames.viewerSavedMap })).toBe("savedMap");
});
