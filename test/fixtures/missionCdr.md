`missionCdr.json` は ROS 2 Jazzy の `rclpy.serialization.serialize_message` で生成した CDR です。型は lightweight-nav-stack の develop の lightnav_msgs を使います。ビルド機の `/tmp` で次のように再生成します。対象リポジトリのリビジョンも記録し、差分を確認してください。

```sh
mkdir -p /tmp/mission-cdr && cd /tmp/mission-cdr
git clone --branch develop https://github.com/RoboCupper-tsukuchallebu/lightweight-nav-stack.git source
mkdir -p ws/src
cp -r source/src/lightnav_msgs ws/src/
# このリポジトリの scripts/generate_mission_cdr.py を /tmp/mission-cdr にコピーする
docker run --rm -v "$PWD:/work" ros:jazzy bash -lc '
  source /opt/ros/jazzy/setup.bash
  cd /work/ws && colcon build --packages-select lightnav_msgs
  source install/setup.bash
  python3 /work/generate_mission_cdr.py > /work/missionCdr.json
'
```

生成した JSON を `test/fixtures/missionCdr.json` にコピーします。bridge から採取した message data は含まれていません。

生成に使った lightweight-nav-stack のリビジョン: `02459ca2d8a4c1586ee57d03a0569307c0fddadf`（Waypoint に到着時の行動の欄が入った PR #131 のマージ）。その後の PR #132（向き合わせ、develop の `c200e97`）と PR #135（手動区間、develop の `a6078ea`）で `Waypoint.msg` と `FollowWaypoints.action` が変わったのはコメントだけで、欄の名前・型・順序は同じなので、バイト列は作り直していません。生成は、手元の Docker の ROS 2 Jazzy（aarch64）で行いました。
