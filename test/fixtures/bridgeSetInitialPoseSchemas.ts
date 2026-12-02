// foxglove_bridge が lightnav_msgs/srv/SetInitialPose の Request と Response に広告するスキーマの文字列（手でなぞって作った合成値。
// 実機の bridge の出力そのものではない）。action の内部サービスと違い、普通の srv なので欄は平らにならない
// （要求は pose が 1 つ。lightnav_msgs/srv/SetInitialPose.srv の `---` の前）。依存する型は名前の順に "MSG: 型名" で後ろに付く。

const separator = "\n================================================================================\nMSG: ";

const timeMessage = `int32 sec
uint32 nanosec
`;
const headerMessage = `builtin_interfaces/Time stamp
string frame_id
`;
const pointMessage = `float64 x
float64 y
float64 z
`;
const quaternionMessage = `float64 x 0
float64 y 0
float64 z 0
float64 w 1
`;
const poseMessage = `Point position
Quaternion orientation
`;
const poseWithCovarianceMessage = `Pose pose
float64[36] covariance
`;
const poseWithCovarianceStampedMessage = `std_msgs/Header header
PoseWithCovariance pose
`;

export const bridgeSetInitialPoseRequestSchema =
  "geometry_msgs/PoseWithCovarianceStamped pose   # frame map。orientation が単位元で covariance[35] < 0 なら yaw 未指定" +
  `${separator}builtin_interfaces/Time\n${timeMessage}` +
  `${separator}geometry_msgs/Point\n${pointMessage}` +
  `${separator}geometry_msgs/Pose\n${poseMessage}` +
  `${separator}geometry_msgs/PoseWithCovariance\n${poseWithCovarianceMessage}` +
  `${separator}geometry_msgs/PoseWithCovarianceStamped\n${poseWithCovarianceStampedMessage}` +
  `${separator}geometry_msgs/Quaternion\n${quaternionMessage}` +
  `${separator}std_msgs/Header\n${headerMessage}`;

export const bridgeSetInitialPoseResponseSchema = "bool accepted\nstring message";
