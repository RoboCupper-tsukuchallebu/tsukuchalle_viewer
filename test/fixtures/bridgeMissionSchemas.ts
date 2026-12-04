// foxglove_bridge（ROS 2 Jazzy、foxglove-sdk の ros-v3.6.0）が FollowWaypoints の内部サービスと
// feedback トピックに広告するスキーマの文字列。ros/src/foxglove_bridge/src/message_definition_cache.cpp の
// get_full_text を手でなぞって作った。Waypoint は lightweight-nav-stack の develop（a6078ea、Issue #108 の PR #135 のあと）の Waypoint.msg と FollowWaypoints.action の中身そのまま。
// - action の Goal・Result・Feedback は入れ子にならず、goal_id や status の後ろにそのまま並ぶ
//   （"unique_identifier_msgs/UUID goal_id\n" + goalDef など）。`goal` や `result` という欄は無い。
// - .action から取った部分は各行の前後の空白が削られ、.msg から取った部分はファイルの中身そのまま。
// - 依存する型は名前の順（std::set）に "\n" + 区切り + "MSG: 型名\n" + 中身 で後ろに付く。
// CDR では入れ子の構造体も欄が並ぶだけなので、平らなスキーマで書いたバイト列は ROS の型のバイト列と同じになる。

const separator = "\n================================================================================\nMSG: ";

const uuidMessage = `# A universally unique identifier (UUID).
#
#  http://en.wikipedia.org/wiki/Universally_unique_identifier
#  http://tools.ietf.org/html/rfc4122.html

uint8[16] uuid
`;

const waypointMessage = `float64 x
float64 y
float64 arrival_radius_m        # 0 のとき mission の default_arrival_radius_m

# 以降の欄は省略可。既定（すべて 0 / 空 / false）は従来の動き: 中間点は PASS、最後の点は STOP（Issue #108）。
string profile                  # この点に向かう区間の設定名。"" = 既定。空でない値は未対応で、送信時に拒否する（PR 2 で対応）

uint8 ARRIVAL_PASS=0            # 通過: 止まらず、減速もしないで次の区間へ。最後の点では STOP に読み替える
uint8 ARRIVAL_STOP=1            # 止まる: 速度 0 で到着とし、すぐ次へ
uint8 ARRIVAL_WAIT=2            # 待機: 止まって wait_s 秒待ってから次へ
uint8 ARRIVAL_PAUSE=3           # 一時停止: 止まって PAUSED。resume で次へ
uint8 ARRIVAL_MANUAL=4          # 手動区間: 止まって MANUAL（経路を出さず、パッドの手動に任せる）。resume_manual で今の位置から次の点へ。最後の点なら完了
uint8 arrival_action            # 着いたときの行動。未知の値は送信時に拒否する

float32 wait_s                  # ARRIVAL_WAIT の待ち秒数。0 以上 600 以下
bool align_heading              # 着いたあと heading_rad に向き合ってから次へ（controller がその場で回る。向きが合うまで回り続け、時間切れは無い）。ARRIVAL_PASS とは両立せず、送信時に拒否する
float32 heading_rad             # map 座標系の向き（align_heading が true のときだけ使う）
`;

const timeMessage = `# This message communicates ROS Time defined here:
# https://design.ros2.org/articles/clock_and_time.html

# The seconds component, valid over all int32 values.
int32 sec

# The nanoseconds component, valid in the range [0, 1e9), to be added to the seconds component.
# e.g.
# The time -1.7 seconds is represented as {sec: -2, nanosec: 3e8}
# The time 1.7 seconds is represented as {sec: 1, nanosec: 7e8}
uint32 nanosec
`;

export const bridgeSendGoalRequestSchema = "unique_identifier_msgs/UUID goal_id\nWaypoint[] waypoints\nuint32 start_index" +
  `${separator}lightnav_msgs/Waypoint\n${waypointMessage}` +
  `${separator}unique_identifier_msgs/UUID\n${uuidMessage}`;

export const bridgeSendGoalResponseSchema = "bool accepted\nbuiltin_interfaces/msg/Time stamp" +
  `${separator}builtin_interfaces/msg/Time\n${timeMessage}`;

export const bridgeGetResultRequestSchema = "unique_identifier_msgs/UUID goal_id\n" +
  `${separator}unique_identifier_msgs/UUID\n${uuidMessage}`;

export const bridgeGetResultResponseSchema = "int8 status\nbool success\nstring message\nuint32 reached_count";

export const bridgeFeedbackMessageSchema = `unique_identifier_msgs/UUID goal_id
string state                     # IDLE / PLANNING / FOLLOWING / PAUSED / ALIGNING（向き合わせ中）/ WAITING（待機中）/ MANUAL（手動区間）
uint32 current_waypoint_index
float32 distance_to_waypoint_m
uint32 path_id
uint8 follow_state
uint8 active_layer
bool is_blocked
bool is_stuck
bool is_not_moving
uint8 localization_state         # LocalizationStatus.state の写し（購読が無ければ 255）` +
  `${separator}unique_identifier_msgs/UUID\n${uuidMessage}`;
