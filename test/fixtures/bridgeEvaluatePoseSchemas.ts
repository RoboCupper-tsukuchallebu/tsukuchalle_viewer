// foxglove_bridge が lightnav_msgs/srv/EvaluatePose の Request と Response に広告するスキーマの文字列（契約から手で書いた合成値。
// 実機の bridge の出力そのものではない）。普通の srv なので欄は平らに並ぶ。

export const bridgeEvaluatePoseRequestSchema = `float64 x            # map frame, m
float64 y
float64 yaw          # rad
`;

export const bridgeEvaluatePoseResponseSchema = `bool success         # false = could not evaluate (message says why); NOT "bad pose"
string message
float32 inlier_ratio
float32 refined_dx
float32 refined_dy
float32 refined_dyaw
bool would_track
`;
