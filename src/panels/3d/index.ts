import type { Object3D } from "three";
import type { MountPanel } from "../../layout/panelContext.ts";
import { createMarkerController } from "./markerController.ts";
import { attachClickHandler } from "./clickHandler.ts";
import { attachHandleDragHandler } from "./handleDrag.ts";
import { attachInitialPoseHandler } from "./initialPoseHandler.ts";
import { bindTopDownToggle } from "./topDownToggle.ts";
import { estimateGroundHeight, estimateTypicalHeight } from "./mapHeight.ts";
import { attachOverlays, isInitialPoseMode, onInitialPoseModeChange, registerMapHeightProvider, registerRobotPoseProvider, rememberRobotHeight } from "./viewApi.ts";
import { createCloudController } from "./cloudController.ts";
import { createControlsForm, type ControlsForm } from "./controlsForm.ts";
import { createFrameSelection } from "./frameSelection.ts";
import { createObstacleLayer } from "./obstacleLayer.ts";
import { createObstacleController } from "./obstacleController.ts";
import { setObjectTransform } from "./frameTransform.ts";
import { createPathLayer } from "./pathLayer.ts";
import { createFullMapController } from "./fullMapController.ts";
import { createFullMapLayers } from "./fullMapLayer.ts";
import { createGamepadWaypointLayer } from "./gamepadWaypointLayer.ts";
import { createGamepadWaypointController } from "./gamepadWaypointController.ts";
import { createNavigationDebugLayer, placementReasons, type Placement } from "./navigationDebugLayer.ts";
import { createNavigationDebugController } from "./navigationDebugController.ts";
import { createScene } from "./sceneSetup.ts";
import { createStatusReporter } from "./statusReporter.ts";
import { refreshScene } from "./sceneRefresher.ts";
import { robotHeightInMap, robotPoseInMap, type Odometry } from "./robotPose.ts";
import { frameNames } from "../../config.ts";
import { subscribeData } from "./dataSubscriptions.ts";
import { subscribeTransforms } from "./transformSubscription.ts";
import { transformTreeFor } from "./transformTree.ts";

function createPanelRoot(container: HTMLElement): {
  root: HTMLElement;
  form: ControlsForm;
  status: HTMLElement;
  canvasHost: HTMLElement;
} {
  const root = document.createElement("section");
  root.className = "panel-3d";
  const form = createControlsForm();
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  const canvasHost = document.createElement("div");
  canvasHost.className = "view-3d-canvas";
  root.append(form.root, status, canvasHost);
  container.append(root);
  return { root, form, status, canvasHost };
}

export const mountPanel: MountPanel = (container, context) => {
  const { root, form, status, canvasHost } = createPanelRoot(container);
  const { frame: select, trajectoryInput } = form;
  const report = createStatusReporter(status);
  const setup = createScene(canvasHost);
  if (!setup.ok) {
    report("webgl", setup.reason);
    return () => {
      root.remove();
    };
  }
  const { scene, renderer, controls, robot, overlayGroup, activeCamera } = setup;
  const detachOverlays = attachOverlays(overlayGroup);
  const transformTree = transformTreeFor(context.topicStore);
  const releasePoseProvider = registerRobotPoseProvider(() => robotPoseInMap(transformTree, Date.now()));
  const releases: (() => void)[] = [];
  let odometry: Odometry | undefined;
  const obstacles = createObstacleLayer(scene);
  const pathLayer = createPathLayer(scene, report);
  const gamepadWaypoints = createGamepadWaypointLayer(scene);
  const fullMapLayers = createFullMapLayers(scene);
  const navigationDebug = createNavigationDebugLayer(scene);
  const refresh = () => {
    const robotHeight = robotHeightInMap(transformTree, Date.now());
    if (robotHeight.isAvailable) rememberRobotHeight(robotHeight);
    if (form.obstacle.checked) placeObstacles();
    report("navigationTransform", navigationDebug.applyTransforms(transformTree, frameSelection.selectedFrame).join(" / "));
    refreshScene({
      transformTree,
      selectedFrame: frameSelection.selectedFrame,
      odometry,
      robot,
      overlayGroup,
      clouds: clouds.layers,
      paths: pathLayer.paths,
      gamepadWaypoints,
      fullMapEntries: fullMapLayers.entries(),
      report,
    });
  };
  /** 障害物のグリッドとゾーンを置く。走行デバッグが入っていて TF が無ければ、/lightnav/pose で代わりに置く。 */
  const placeObstacles = () => {
    const selectedFrame = frameSelection.selectedFrame;
    const place = (object: Object3D, frame: string): Placement => {
      if (form.navigationDebug.checked) return navigationDebug.placeInRobotFrame(object, frame, transformTree, selectedFrame);
      return setObjectTransform(object, frame, selectedFrame, transformTree) ? "transform" : "none";
    };
    const gridFrame = obstacles.frame;
    report("obstacleTransform", gridFrame ? placementReasons("障害物の grid", place(obstacles.gridGroup, gridFrame), gridFrame, selectedFrame).join("") : "");
    const zoneFrame = obstacles.zoneFrame;
    if (!zoneFrame) obstacles.zoneGroup.visible = false;
    report("obstacleZones", zoneFrame ? placementReasons("障害物のゾーン", place(obstacles.zoneGroup, zoneFrame), zoneFrame, selectedFrame).join("") : "");
  };
  // 地図ファイルの全表示が入っている間は、TF に map が無くても表示フレームに map を選べるようにする（localization が動いていなくても見るため）。
  const frameSelection = createFrameSelection(select, transformTree, refresh, isInitialPoseMode, () => fullMap.isActive());
  releases.push(onInitialPoseModeChange(() => { frameSelection.update(); }));
  obstacles.clear();
  const clouds = createCloudController(scene, context, form, report, refresh);
  const fullMap = createFullMapController({ form, layers: fullMapLayers, refresh, updateFrames: () => { frameSelection.update(); }, report });
  releases.push(() => { fullMap.dispose(); });
  // 既定で ON のスイッチは作った時点で購読を始め、refresh が clouds を読むので clouds の後に作る。
  releases.push(createObstacleController(context, form, obstacles, refresh, report));
  releases.push(createGamepadWaypointController(context, form, gamepadWaypoints, refresh, report));
  releases.push(createNavigationDebugController(context, form, navigationDebug, refresh, report));
  releases.push(subscribeTransforms(context, transformTree, report, () => { frameSelection.update(); }));
  frameSelection.update();
  releases.push(
    subscribeData(
      context,
      trajectoryInput,
      pathLayer,
      report,
      (value) => {
        odometry = value;
      },
      refresh,
    ),
  );
  releases.push(
    attachClickHandler(
      renderer.domElement,
      activeCamera,
      transformTree,
      () => frameSelection.selectedFrame,
      report,
    ),
  );
  /** 保存地図（map 座標で届いたもの）の点群。初期位置の z を決めるのに使う。 */
  const savedMapPoints = () => {
    const layer = clouds.layers.get("savedMap");
    return layer?.frame === frameNames.map ? layer.pointData() : undefined;
  };
  releases.push(registerMapHeightProvider((x, y) => {
    const points = savedMapPoints();
    return points ? estimateGroundHeight(points.positions, points.count, x, y) : undefined;
  }));
  releases.push(
    attachInitialPoseHandler(
      renderer.domElement,
      activeCamera,
      controls,
      () => frameSelection.selectedFrame,
      () => {
        const points = savedMapPoints();
        return points ? estimateTypicalHeight(points.positions, points.count) : undefined;
      },
      report,
    ),
  );
  releases.push(
    attachHandleDragHandler(
      renderer.domElement,
      activeCamera,
      controls,
      overlayGroup,
      transformTree,
      () => frameSelection.selectedFrame,
      report,
    ),
  );
  releases.push(createMarkerController(form.root, scene, context, transformTree, () => frameSelection.selectedFrame, report));
  releases.push(bindTopDownToggle(form.topDownButton, setup.setTopDown));
  const stopRendering = setup.startRendering();
  return () => {
    stopRendering();
    releases.forEach((release) => {
      release();
    });
    clouds.dispose();
    detachOverlays();
    releasePoseProvider();
    setup.dispose();
    root.remove();
  };
};
