// トピック名・サービス名の既定値。画面で変えられるようにするのは各パネルの PR。
// 接続先（ホスト名・IP アドレス）はここに書かない（connection/connectionUrls.ts がページのホストから作る）。

const mission = "/lightnav/mission";
const followWaypointsAction = `${mission}/follow_waypoints`;

export const topicNames = {
  // 3D
  localGrid: "/lightnav/local_grid",
  // 元の点群。画面の欄で選べる（rosbag の記録もこちら）。
  velodynePoints: "/velodyne_points",
  alignedScan: "/lightnav/localization/aligned_scan",
  localizationOdometry: "/lightnav/localization/odom",
  // Issue #1 の 2026-11-09 の決定に合わせる。
  savedMap: "/lightnav/localization/map_cloud",
  // ボクセルで間引いたビューア向けの点群（xyz の float32 だけ。tsukuchalle_description Issue #17、このリポジトリの Issue #37）。
  viewerVelodynePoints: "/viewer/velodyne_points",
  viewerAlignedScan: "/viewer/aligned_scan",
  viewerSavedMap: "/viewer/map_cloud",
  savedTrajectory: "/lightnav/localization/path",
  missionPath: "/lightnav/path",
  // ゲームパッドで登録した waypoint（nav_msgs/Path、transient_local、frame map。lightnav Issue #109）。閲覧用の接続で購読するだけ。
  gamepadWaypoints: "/lightnav/gamepad_waypoints",
  // 走行のデバッグ表示（閲覧用の接続で購読するだけ）
  navigationPose: "/lightnav/pose",
  commandVelocity: "/cmd_vel",
  rawCommandVelocity: "/lightnav/cmd_vel_raw",
  arcCandidates: "/lightnav/controller/arc_candidates",
  transform: "/tf",
  staticTransform: "/tf_static",
  // 状態
  localizationStatus: "/lightnav/localization/status",
  followStatus: "/lightnav/follow_status",
  obstacleStatus: "/lightnav/obstacle_status",
  diagnostics: "/diagnostics",
  lowBattery: "/system/low_battery",
  bridgeSystemInformation: "/foxglove_bridge/sysinfo",
  // 地図
  rtkFix: "/rtk/fix_all",
  fix: "/fix_all",
  // waypoint（action は隠しサービスとトピックで扱う。仕様 3.3 節）
  missionFeedback: `${followWaypointsAction}/_action/feedback`,
  missionStatus: `${followWaypointsAction}/_action/status`,
} as const;

// robot は waypoint の表示などに使う車体の frame。footprint は localization の推定と初期位置の frame（localization の base_frame）。
export const frameNames = { map: "map", robot: "base_link", footprint: "base_footprint" } as const;

/**
 * 3D の点群の欄の候補。先頭が既定（ユーザー決定 2026-12-03: 帯域を減らすため、間引いたトピックを見る）。
 * 元のトピックも欄で選べる。
 */
export const cloudTopicChoices = {
  pointCloud: [topicNames.viewerAlignedScan, topicNames.alignedScan],
  velodyne: [topicNames.viewerVelodynePoints, topicNames.velodynePoints],
  savedMap: [topicNames.viewerSavedMap, topicNames.savedMap],
} as const;

export const defaultPointCloud = cloudTopicChoices.pointCloud[0];

export const serviceNames = {
  sendGoal: `${followWaypointsAction}/_action/send_goal`,
  getResult: `${followWaypointsAction}/_action/get_result`,
  cancelGoal: `${followWaypointsAction}/_action/cancel_goal`,
  pause: `${mission}/pause`,
  resume: `${mission}/resume`,
} as const;

// diagnostics の status の名前（datagnss-ma10p-ros2 ほか）
export const diagnosticNames = {
  battery: "host: battery",
  receiver: "ma10p_node: receiver",
  correction: "ma10p_node: CLAS",
  satellites: "ma10p_node: satellites",
  rtk: "rtklib_fix_node: RTK",
  localizationGnss: "localization_node: GNSS",
} as const;

export const pointCloudLimits = {
  /** 1 つの点群で描く点の上限。超えたら等間隔に間引く。 */
  defaultMaximumPoints: 200_000,
  /** 保存した地図は 1 回だけ届くので別の上限にする。 */
  savedMapMaximumPoints: 2_000_000,
  /** 「地図ファイルを全部表示」（map.pcd）で描く点の上限（Issue #53）。lightnav の map.pcd は約 296 万点。超えたら等間隔に間引く。 */
  fullMapMaximumPoints: 3_500_000,
  /** 走行軌跡（trajectory.csv）の線の点の上限。超えたら等間隔に間引く。 */
  trajectoryMaximumPoints: 500_000,
} as const;

// 地図タイル（国土地理院の標準地図が既定。出典の表示が要る。仕様 3.4 節）
export const mapTiles = {
  standardUrlTemplate: "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png",
  photoUrlTemplate: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
  osmUrlTemplate: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  photoMinimumNativeZoom: 14,
  photoMaximumNativeZoom: 18,
  minimumZoom: 9,
  maximumZoom: 18,
} as const;

// 停止・一時停止の応答を待つ時間。これを過ぎたら赤く出し続ける（仕様 6 章の 3）。
export const stopResponseTimeoutMs = 5000;

export const staleThresholdMs = {
  /** 途中の動的な TF がこれより古いと waypoint を置けない。 */
  dynamicTransform: 1000,
  /** 状態・diagnostics・sysinfo の受信間隔。 */
  status: 5000,
} as const;

export const storageKeys = {
  selected3dFrame: "tsukuchalle-viewer.selected3dFrame",
  selectedTab: "tsukuchalle-viewer.selectedTab",
  /** 3D の点群（と velodyne）の点の大きさ（m）。Issue #45。 */
  pointSize: "tsukuchalle-viewer.pointSize",
  /** 3D の保存地図の点の大きさ（m）。Issue #45。 */
  mapPointSize: "tsukuchalle-viewer.mapPointSize",
} as const;

/** 3D の点群・保存地図の点の大きさ（m。遠くにあるほど小さく見える）。既定は今までの大きさ。 */
export const pointSizeMeters = {
  default: 0.08,
  minimum: 0.01,
  maximum: 1,
  step: 0.01,
} as const;

// 手動走行の最大の速さ（Issue #16）。上限の数（0.6・1.5 など）はロボット側の設定ファイルだけが持つ。ここには書かない。
const teleopNode = "/teleop_twist_joy_node";

export const teleopSpeedParameterNames = {
  /** 直進の最大の速さ（m/s）。読む・書く。 */
  linear: `${teleopNode}.scale_linear.x`,
  /** 旋回の最大の速さ（rad/s）。読む・書く。 */
  angular: `${teleopNode}.scale_angular.yaw`,
  /** ロボット側の上限（m/s）。読むだけ。 */
  linearLimit: `${teleopNode}.scale_linear_limit.x`,
  /** ロボット側の上限（rad/s）。読むだけ。 */
  angularLimit: `${teleopNode}.scale_angular_limit.yaw`,
} as const;

export const teleopSpeedSlider = {
  linear: { minimum: 0.1, step: 0.05, fractionDigits: 2, unit: "m/s" },
  angular: { minimum: 0.3, step: 0.1, fractionDigits: 1, unit: "rad/s" },
} as const;

/** 今の値を読み直す間隔。前の返事が来るまでは次を送らない。 */
export const teleopSpeedPollIntervalMs = 2000;

/** setParameters の返事を待つ時間。ブリッジの待ち時間（5 秒 + 5 秒）より長くする。 */
export const teleopSpeedSetTimeoutMs = 12_000;

/** 今の値の読み直しで、返事を待つ時間。これを過ぎたら次の読み直しに進む。 */
export const teleopSpeedReadTimeoutMs = 5000;

// lightnav の走行の調整（Issue #25）。値の既定・起動時の値はロボット側の設定ファイルだけが持つ。ここには書かない。

/** 今の値を読み直す間隔。前の返事が来るまでは次を送らない。 */
export const lightnavTuningPollIntervalMs = 3000;
// nav を起動し直したあと、ノードが active になったかを読む間隔と、待つ上限（ミリ秒）。
export const navLifecyclePollIntervalMs = 3000;
export const navLifecycleTimeoutMs = 90_000;

/**
 * 今の値の読み直しで、返事を待つ時間。ブリッジはノードごとに最大 5 秒待つので、それより長くする
 * （ノードが 1 つ止まっていても、ほかのノードの値は返ってくる）。
 */
export const lightnavTuningReadTimeoutMs = 8000;

/** setParameters の返事を待つ時間。ブリッジの待ち時間（5 秒 + 5 秒）より長くする。 */
export const lightnavTuningSetTimeoutMs = 12_000;
