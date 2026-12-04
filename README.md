# tsukuchalle_viewer

つくちゃれ部のロボットを、ブラウザから見る・操作するための Web ビューアです。X13 の foxglove_bridge（Foxglove WebSocket、副プロトコル `foxglove.sdk.v1`）につなぎ、Three.js で描きます。仕様は [Issue #1](../../issues/1) にあります。

今できること:

- `foxglove.sdk.v1` の薄いクライアント（`src/connection/`）。申し出る副プロトコルは `foxglove.sdk.v1` だけ。切れたら 1 秒から間隔を延ばして（最大 10 秒）つなぎ直し、トピックは名前で購読し直す。
- cdr（ROS 2）と json のデコード（`src/decoding/`）。トピックごとの最新値と受信時刻を持つ store（`src/store/`）。
- 上部バー（閲覧用・書き込み用それぞれの接続の状態、capabilities）と、7 つのタブ（3D・地図・衛星・状態・パラメータ・サービス・チャネル）。停止・一時停止は押せる（書き込みのスイッチが無効でも使える）。書き込みのスイッチは、有効にしたときだけ waypoint・サービス・手動走行の速さなどの書き込みを使えるようにする。

## 安全について

- **画面の停止は非常停止ではありません。** 通信が切れると届きません。ロボットの非常停止スイッチの代わりにしないでください。
- ロボットを動かす操作（PR 7 以降）は、書き込みのスイッチを画面で有効にしたときだけ使え、送る前に必ず確認の画面を出します。スイッチは開き直すと無効に戻ります。
- 画面のスイッチは防護ではありません。本当の制限は bridge の設定で行います。

## 接続先

閲覧用はページと同じ origin の `/ws`、書き込み用は `/ws-control` です（`ws:` か `wss:` はページに合わせる）。nginx がそれぞれ別の foxglove_bridge に中継します。接続先をコードに書きません。

- 閲覧用の接続先は、URL の `?ws=ws://ホスト:ポート` で変えられます（`ws:` と `wss:` だけ）。変えたときは上部バーに接続先が出ます。
- 閲覧用の接続先を変えたときは、書き込み用の接続は作りません。書き込み用の接続先は URL でも画面でも変えられません。

### MarkerArray

3D タブのトピック一覧で MarkerArray の表示を切り替えられます。`/lightnav/controller/arc_candidates` は既定でオンです。対応 type は ARROW、CUBE、LINE_STRIP、LINE_LIST、SPHERE_LIST、TEXT_VIEW_FACING です。ADD は ns と id の組で置換し、DELETE と DELETEALL に対応します。lifetime が正なら期限後に削除し、0 なら保持します。更新は 100 ms ごと（最大 10 Hz）に反映します。

各 marker の frame_id から表示フレームへの TF がない場合は非表示にし、status にフレーム名を表示します。空の frame_id も不正として非表示にし、status に表示します。線幅（scale.x）と頂点ごとの alpha（colors）は反映されません。

### 初期位置（自己位置推定）

3D タブの「初期位置（自己位置推定）」から、lightnav の localization に初期位置を入れられます（Issue #23）。localization は起動し直すと初期位置待ち（INITIALIZING）になり、`/localization_node/set_initial_pose`（`lightnav_msgs/srv/SetInitialPose`、書き込み用の接続）を呼ぶと TRACKING になります。

- **入れ方**: 「地図をクリックして設定」を押すと設定モードになり、3D の地図の上で、クリックが位置、ドラッグが向き（押した点から離した点へ）になります。モード中はカメラが動かず、waypoint も置けません。数値（x, y, z, yaw 度）でも入れられます。向きを決めずに放した（クリックだけ）ときは、入力済みの yaw の指定をそのまま保ちます（一度も指定していなければ未指定のまま）。「向きを指定する」を外したときは **yaw 未指定**で送ります（orientation が単位元、`covariance[35] < 0`。lightnav が静止スキャンの照合で yaw を決める）。
- **表示フレーム**: モード中は表示フレームを map に固定します。INITIALIZING 中は map → odom の TF が出ないので、地図（既定は `/viewer/map_cloud`。3D の「保存地図」の欄のトピック。frame map）を map のまま見て、TF なしで位置を決めます。
- **z の決め方**（屋外の地図では z=0 だと照合が inlier 0 で失敗する）: クリックした x, y の水平半径 1 m 以内にある保存地図の点（足りなければ 3 m まで広げる。10 点未満なら使わない）の z を低い方から並べ、下位 10% の点の値を使います。壁や木の高い点に引っぱられず、最小値のような外れ値にも弱くないためです。点群が無い・近くに点が無いときは、最後に取れた map → base_footprint の z（前回の自己位置。localization の推定と初期位置は base_footprint の姿勢。base_footprint の TF が無いときだけ base_link を使い、その旨と、車体の高さ分ずれうることを表示する）を、z が空のときだけ入れます。x, y を数値で変えたときは、z を自分で入れていなければ新しい位置の地図の高さで取り直し、点が無ければ「z を確かめてください」と表示します。どちらも無ければ z は空のままで、入力するまで送れません（0 は入れません）。z の入力欄は常に編集でき、どの方法で決めた値かを欄の下に出します。地図の高さが場所で違うため、クリックの光線は、その場所の地面の高さの平面に当てるよう取り直します。
- **送信**: 書き込みのスイッチが有効で、書き込み用の接続があるときだけ押せます。確認画面に x, y, z, yaw（未指定ならその旨）を出し、自己位置が INITIALIZING 以外のときは「位置推定がリセットされ、odom が一時止まる」警告を出して、「送信」を押したときだけ送ります。mission が走行中（feedback の state が FOLLOWING か PLANNING。受信から 5 秒以内）のときは、確認画面を出さず送信を拒否し、先に一時停止・停止するよう表示します（一時停止中は送れる）。共分散の対角は、x, y が 0.25、z が 0.1、roll・pitch が 0.01、yaw が 0.1 です。
- **送る前の検証**: 要求の値が bridge の広告した schema の欄と過不足なく一致するかを、送る前に調べます。欄が足りない・余る・配列の長さが違うときは送らず、欄の位置を表示します（足りない欄を 0 で埋めません）。
- **応答**: 応答の accepted と message を表示します。待ち時間は 30 秒で、過ぎたら失敗とは言わず、自己位置の状態を確かめるよう表示します。パネルの最下行に、`/lightnav/localization/status` の state（TRACKING など）を常に出します。

## 開発

Node 24 が要ります。

```sh
npm ci
npm run dev        # http://localhost:5173
npm test           # Vitest
npm run typecheck # tsc --noEmit
npm run lint
npm run build      # tsc と vite build
npx playwright install chromium   # 初回だけ
npm run test:e2e   # vite build のあと、Playwright（幅 360 px の画面の試験）
```

`vite dev` から bridge へ直接つなぐときは、commit しない `.env.local` に中継先を書きます。

```sh
VIEWER_DEV_BRIDGE_URL=ws://localhost:8765
VIEWER_DEV_CONTROL_BRIDGE_URL=ws://localhost:8766
```

それぞれ未設定なら対応する dev proxy は作りません。

試験は、`ws` で立てた偽の `foxglove.sdk.v1` サーバーとの接続試験（`test/foxgloveClient.test.ts`）、op とバイナリのフレーム、CDR の単体試験、happy-dom による画面の試験です。幅 360 px（スマートフォン）で、どのタブでも停止・一時停止が画面の中に見え、ページを下まで送っても見え続けることは、Playwright（Chromium、`e2e/`）が偽のサーバーにつないで確かめます。

## 配信（X13）

ビューアは Docker の nginx から配ります。ビルドはビルド機で行い、イメージをロボット PC に送ります（Mac の Docker は使いません）。

```sh
# ビルド機で、コミット済みのクローンの中から
scripts/deploy.sh <ロボットの SSH 先>
```

`scripts/deploy.sh` は `compose.yaml` と `.env.example` をロボット PC の `~/tsukuchalle_viewer/` に送ります。初回だけ `.env.example` を `.env` に写して（必要なら編集して）起動します。

```sh
cd ~/tsukuchalle_viewer
cp .env.example .env   # 初回だけ
docker compose up -d
```

`compose.yaml` は `restart: "no"` です（tsukuchalle_description の `compose.yaml` に合わせている。ロボット PC を再起動したあとは、人が `docker compose up -d` します）。nginx のイメージは digest で固定しています。

| 変数 | 既定 | 意味 |
|---|---|---|
| `VIEWER_PORT` | 8080 | ビューアが待ち受けるポート |
| `VIEWER_BRIDGE_PORT` | 8765 | `/ws` の中継先。同じホストの foxglove_bridge のポート |
| `VIEWER_CONTROL_BRIDGE_PORT` | 8766 | `/ws-control` の中継先。仮の既定で、2 本目の bridge の設定に合わせる |
| `VIEWER_ALLOWED_ORIGINS` | 空 | 書き込み用に許可する Origin（空白区切り） |
| `VIEWER_ALLOWED_HOSTS` | 空 | 書き込み用に許可する Host（空白区切り） |

書き込み用の 2 本目の bridge はループバックだけで待ち受ける必要があり、tsukuchalle_description 側で用意します。導入前は、許可リストが設定されていれば `/ws-control` は 502 となり、書き込み用は「つなぎ直し中」のままです。このあいだ、停止・一時停止と書き込みの操作は届きません。

許可リストが空なら `/ws-control` はすべて 403 です。Host と Origin はブラウザが送るヘッダーの値をそれぞれ完全一致で照合します。値に使える文字は英数字と `._:/[]-` だけで、それ以外を含む値は無視します。例は `.env.example` を参照してください。閲覧用 `/ws` に Origin 制限はありません。

`compose.yaml` は `network_mode: host` です。ブラウザからは `http://<ロボット PC>:<VIEWER_PORT>/` を開きます（Tailscale 越し）。

## CI

`.github/workflows/ci.yml`

- `build`（必須）: `npm ci`、`tsc --noEmit`、`eslint .`、`vitest run`、`vite build`、Playwright（Chromium だけ入れて `playwright test`）。
- `docker`（必須ではない）: イメージを作って起動し、ページが返ることと、`/ws` が `Upgrade` と `Sec-WebSocket-Protocol` を通して偽の bridge に中継されることに加え、`/ws-control` の許可された接続と Host・Origin の不一致や Origin 欠落時の 403 を確かめる。

## ライセンス

未定（仕様 7.2 の 5 で MIT を提案中）。

## 公開リポジトリです

IP アドレス、ホスト名、メールアドレス、緯度経度などの位置、個人の情報を、コード・文書・commit・PR に書かないでください。

### 3D 表示

3D タブでは TF を使って点群、保存地図、軌跡、走行経路とロボットを表示します。表示フレーム、点数の上限、点群・velodyne・保存地図・軌跡のトピックを変更できます。地面のクリックは map 座標に変換され、TF が不足または古い場合は理由を表示します。

点群・velodyne・保存地図は、既定で、ボクセルで間引いたビューア向けのトピック（`/viewer/*`）を見ます（帯域を減らすため。ユーザー決定 2026-12-03、Issue #37）。間引くノードは tsukuchalle_pointcloud の `viewer-velodyne`・`viewer-aligned-scan`・`viewer-map` です（同リポの Issue #8、tsukuchalle_description の Issue #17）。2026-12-03 にロボット PC で測った値: velodyne 15.4 MB/s → 0.29 MB/s、aligned_scan 4.5 MB/s → 0.33 MB/s（どちらも 10 Hz）、保存地図は 0.4 m で間引いて 4,776 点（室内の地図）。元のトピックは、欄の候補から選ぶか、名前を入れれば見られます。

| 欄 | 既定（間引いたもの） | 元のトピック |
|---|---|---|
| 点群 | `/viewer/aligned_scan` | `/lightnav/localization/aligned_scan` |
| velodyne のトピック | `/viewer/velodyne_points` | `/velodyne_points` |
| 保存地図 | `/viewer/map_cloud` | `/lightnav/localization/map_cloud` |

- 間引いたトピックは x, y, z（float32）だけです。ビューアは前から高さで色を付けているので、色の付き方は変わりません。
- 間引くノードがロボット PC で動いていないと、既定の点群と保存地図は何も出ません。そのときは欄で元のトピックを選んでください。選んだトピックが bridge に出ていない（advertise されていない）ときは、その欄のそばに「このトピックは今出ていません」と出します（つなぐ前や切れている間は出しません。velodyne はスイッチが ON のときだけ）。選んだトピックは保存しないので、ページを開き直すと既定に戻ります。
- 保存地図は、間引くノードで 0.4 m のボクセルに間引きます（ユーザー決定 2026-12-03、tsukuchalle_description の Issue #17）。lightnav は `map_cloud` をすでに 0.2 m で間引いているので、0.4 m にして初めて点が減ります。間引くノードが止まると地図が出ず、初期位置の z は地図から決められずに前回の自己位置に頼ります。
- velodyne は必要なときだけ有効にしてください。元の `/velodyne_points` を選ぶと約 1.5 MB × 10 Hz になり、画面に注意を出します。
- 点の大きさは、欄の「点群の点の大きさ (m)」（点群と velodyne）と「地図の点の大きさ (m)」（保存地図）で変えられます（Issue #45）。既定は今までと同じ 0.08 m、0.01〜1 m の範囲に丸めます。数を打つとすぐ描き直し、ブラウザの localStorage に覚えます（読めない・書けないときは既定で動きます）。点は m の大きさなので、遠くの点ほど小さく見えます。
- 初期位置の z（下の「初期位置」）は保存地図の点から決めます。実際の間引きと同じ 2 段（lightnav が 0.2 m の重心で間引く → tsukuchalle_pointcloud の VoxelGrid が 0.4 m で、各ボクセルの通し番号が最小の点をそのまま残す。重心は取らない）で間引いた地図でも、平らな地面・壁のそば（壁の足元の地面が見えず壁の点が残るボクセルを含む）・坂（傾き 0.1 で差 0.15 m 以内）で地面の高さが決まることを、単体試験（`test/3d/voxelMapHeight.test.ts`）で確かめています。

PR 7 からは `src/panels/3d/viewApi.ts` の `onGroundClick(listener: (point: { x: number; y: number }) => void): () => void`、`onGroundClickRejected(listener: (reason: string) => void): () => void`、`addOverlay(object: Object3D): () => void` を import できます。返り値はいずれも登録を解除する関数です。クリックは map 座標の x・y で、ロボットの z の高さにある水平面との交点です。必要な TF がない場合や動的 TF が古い場合は配置できず、理由が通知されます。オーバーレイはパネルを開き直しても再び追加されます。

`addOverlay` に渡す物は **map 座標**で置いてください。パネルが map から表示フレームへの変換を掛けるので、表示フレームが odom や base_link でも印は同じ場所に出ます。map から表示フレームへの TF が無いときは隠れます。

ロボットの位置は `getRobotPoseInMap(): RobotPoseInMap` で取れます。型は `{ isAvailable: true; x: number; y: number; z: number; yawRadians: number } | { isAvailable: false; reason: string }` で、map → base_link の TF から求めます。TF が無い、動的 TF が古い、3D パネルが開かれていないときは `isAvailable: false` と理由を返します（waypoint の確認の画面で、ロボットから最初の waypoint までの距離を出すために使います）。

### TF の購読

TF の購読はアプリ起動時にストアが保持します。3D タブを閉じても map 座標のロボット姿勢を参照できるようにするためです。動的 TF の古さはブラウザでの受信時刻から判断します。3D パネルも表示更新のために同じトピックを購読しますが、接続側が購読を共有します。

### Waypoint と mission

3D の地面をクリックすると map 座標の waypoint が追加されます。一覧で x・y（m）、到達半径（0 は mission の既定値）、順序、削除を編集できます。

置いた waypoint は、3D の橙色の点をドラッグして動かせます（マウスもタッチも）。
- 点を押してから 6 ピクセル以上動かすとドラッグになり、離した時点で位置が確定して一覧の x・y も変わります。ドラッグ中はカメラを回さず、表示だけが動きます。6 ピクセル未満で離したときは何も変わらず、新しい点も置きません（クリックとドラッグを分けるしきい値は、初期位置の向き指定とクリックの配置も同じ 6 ピクセルです）。Escape（または pointercancel）で取り消せます。
- 点をつかめる範囲は、画面上の点の大きさと最小半径（マウス 12 ピクセル、タッチ・ペン 24 ピクセル）の大きい方です。点のないところのドラッグはこれまでどおりカメラ操作、クリックは新しい点の配置です。
- つかんだ位置と点の中心のずれは保たれるので、押した瞬間に点が跳びません。点は map の x・y だけが動き、高さはロボットの高さに合わせます（クリックの配置と同じ）。
- 2 本目以降の指では点をつかみません。つかんでいる間に別の指が触れたら、ピンチなどとみなして取り消し（位置は元のまま）、すべての指が離れるまでカメラも止めたままにします（途中の指をカメラに渡すと、1 本指の回転として受けて大きく振れるため）。すべて離せば、通常どおり操作できます。点の位置は、画面に描いている高さで判定します。
- 初期位置の設定モード中は点をつかめません（その間の押下は初期位置の指定に使われます）。
- 動かすのは画面の中の編集なので、書き込みスイッチは要りません（送信にだけ要ります）。
- 送信済みの mission には影響しません。mission が受理されたあとに一覧を変えると、一覧の下に「送信済みの mission には反映されていません」と出ます。「mission に送信」で送り直すと反映され、注意は消えます。送信の確認画面には、前回送った内容から変わった点（番号と変更前→変更後）が出ます。一度も送っていないときは「前回送った内容: なし」と出ます。

各点には、3D の上に橙色の番号（1 始まり）が出ます。ゲームパッドの点の番号（黄緑）とは色で見分けます。一覧の各行にも同じ番号が付き、並べ替え・削除のたびに付け直します（Issue #39）。

「YAML を保存」は、今の一覧を lightnav の `send_waypoints` が読む形の YAML としてブラウザからダウンロードします（`waypoints_<UTC の日付>_<時刻>.yaml`）。ロボットには送らず、一覧も変えません。点が 0 個のあいだは押せません（`send_waypoints` が 0 点のファイルを断るため）。形は lightnav の `waypoint_files.py` に合わせています。

```yaml
frame_id: map
waypoints:
- x: 1.500000
  y: -2.000000
  arrival_radius_m: 0.800000
```

- 最上位の欄の名前は **`waypoints`** です（Issue #39 の本文は `points` と書いていますが、lightnav が読み書きするのは `waypoints` で、コードに合わせています）。
- 数は必ず小数点つきの固定の桁（小数 6 桁）で書きます。`1e-7` のような小数点の無い指数表記は、PyYAML が文字列として読み、lightnav に断られるためです。
- 到着時の行動の欄（次の節）は、既定の動き（通過・待たない・向きなし）の点には書かず、既定以外のときだけ lightnav の `waypoint_to_dict` と同じ書き方で足します（`arrival_action: wait`、`wait_s`、`align_heading: true` と `heading_rad`、`profile`）。
- 保存しようとした一覧に、lightnav が読み込みで止める点（待つ秒数が範囲外、通過と向き合わせの組み合わせなど）があると、保存せず、何番目かと理由を出します。

#### YAML の読み込み（Waypoints パネル）

「YAML ファイルから読み込む」（ブラウザのファイル）と、「ロボットの waypoint」の「一覧を読み込む」→ 選んで「選んだファイルを取り込む」（ロボット PC の `data/waypoints/`。service-manager の読み取り専用 API、次の節）は、同じ検査を通して一覧を**置き換えます**（既定。「読み込み方」で後ろ・前に足すこともできます。上の「読み込み方」）。

- 検査は lightnav の `parse_waypoints_document` に合わせています。`frame_id` は `map` だけ（無ければ `map`）、`waypoints` は 1 点以上の配列、`x`・`y`・`arrival_radius_m`（0 以上）は有限の数、到着時の行動の欄は契約どおり。`yaw`・`stamp`・`position_std_m` は、lightnav と同じく、null でなければ有限の数かを調べます（値は一覧の点には持たせません）。合わなければ取り込まず、画面に理由を出します（何番目の欄かを含む）。lightnav が読み込みで断るファイルは、ここでも断ります。逆に、lightnav が読めてもここでは断る書き方があります（次の YAML の版の注意）。
- 知らない欄（`recorded_with`・`correction_m`・`flagged` など）は読み飛ばします。将来 lightnav が欄を増やしても、読み込みは壊れません。
- 一覧に点があるときは、置き換える（足す）前に確認の画面を出します。確認している間に一覧（走り始める点を含む）が変わったときは、取り込みません。
- 取り込みは一覧に入れるだけで、mission には送りません。送るには、これまでどおり「mission に送信」の確認を通します。
- 読み込みには npm の `yaml`（eemeli/yaml、ISC、2.9.1 に固定）を使います。サイズは 1 MiB まで。
- `points:` という欄は読みません（lightnav が読むのは `waypoints:` です）。

#### 点ごとの到着時の行動（lightnav の Issue #108）

一覧の各点に、「到着時」（通過・止まる・待つ・一時停止・手動区間）、「待つ秒」（0〜600。「待つ」のときだけ入力できます）、「向きを合わせる」と「向き °」（度で入力し、rad で送ります。3D に向きの矢印を出します）を設定できます。何も設定しない点は、これまでどおりの動き（中間点は通過、最後の点は止まる）です。

- 意味は lightnav の `Waypoint.msg` と `lightnav_mission` の README に合わせています。通過 = 止まらず次の区間へ、止まる = 止まってすぐ次へ、待つ = 止まって `wait_s` 秒待つ、一時停止 = 止まって PAUSED（既存の「再開」で次へ）、手動区間 = 止まって MANUAL（下を参照）。**最後の点の「通過」は、lightnav では「止まる」として動きます**（送信の確認画面にも出します）。
- 送る前に、lightnav の `find_waypoint_problem` と `find_unsupported_feature` と同じ検査をします。不正な点（待つ秒数が範囲外、通過と向き合わせの組み合わせなど）があると、確認の画面も出さず、送らずに理由（何番目か）を出します。
- **向き合わせ（`align_heading`）は送れます**（lightnav の PR #132 のあと）。点に着いて止まったら、lightnav の controller がその場で回って `heading_rad`（map 座標系、rad）に向き合い、それから次の行動（待つ・一時停止・次の区間）へ進みます。**向きが合うまで回り続け、時間切れはありません**。障害物で止まっていても勝手に次へ進まず、feedback の `state` は `ALIGNING` のままです。通過と向き合わせの組み合わせは、最後の点でも lightnav が拒否するので、ビューアも送らずに理由を出します。PR #132 より前の lightnav に向き合わせの点を送ると、lightnav が goal を拒否します（`align_heading` の欄は型にあるので、ビューアでは気づけません。lightnav を先に更新してください）。
- **手動区間（`arrival_action` = MANUAL）は送れます**（lightnav の PR #135 のあと）。点に着いて止まると、mission は `MANUAL` になって経路を出さず、人がパッド（A を押しながら）で動かします。自動に戻すのはパッドの X か、Waypoints タブの「手動区間から自動に戻る」ボタンです（どちらも `/lightnav/mission/resume_manual`。今の位置から次の点へ計画し直して**ロボットが自分で走り出す**）。
  - ボタンは feedback の `state` が `MANUAL` のときだけ出し、書き込みのスイッチが有効で書き込み用の接続があるときだけ押せます。押すと確認の画面を出し、確認の間に `MANUAL` を抜けた・スイッチを切ったときは送りません。mission が断ったとき（自己位置が `LOST`・`INPUT_STALE`・`INITIALIZING`、姿勢が古いなど）は、理由をボタンの下に出します。
  - 状態の表示は「MANUAL（手動区間。パッドの X で自動に戻ります）」です。`MANUAL` の間は上部バーのボタンを「一時停止」のままにします（`MANUAL` の一時停止は mission が断ります。上部バーの「再開」でも mission は手動区間を抜けますが、ビューアでは専用のボタンを使います）。
  - 書き込み用 bridge の許可リストに `/lightnav/mission/resume_manual` が要ります（tsukuchalle_description の `config/foxglove_bridge_write.yaml`）。許可が無いと、ボタンを押したとき「サービスまたは型がありません」と出ます。
- `profile` は lightnav がまだ拒否するので、選択肢には出していません。YAML から読んだ点にあれば、一覧に表示して、送れない旨を出します。
- goal は `lightnav_msgs/Waypoint` の全欄（`profile`・`arrival_action`・`wait_s`・`align_heading`・`heading_rad` を含む）で組みます。bridge が広告した Waypoint の型に、これらの欄が無い（古い lightnav）と、欄が黙って落ちて「通過」で走るのを避けるため、送らずに断ります（lightnav を更新してください）。型との一致は `test/fixtures/missionCdr.json`（lightnav の PR #131 のあとの型で rclpy が作ったバイト列。PR #132 は Waypoint の欄を変えず、コメントだけなので作り直していません）と `test/fixtures/bridgeMissionSchemas.ts` で固定しています。
- **デプロイの順番**: 送信の照合を厳密にしたので、古い lightnav（Issue #108 の PR #131 より前）につなぐと、既定の点だけの goal も含めて送れません（理由は画面に出ます）。lightnav を先に（または同時に）更新してください。
- 書き込み用 bridge の許可リスト（tsukuchalle_description の `config/foxglove_bridge_write.yaml`）は、サービスの名前（`send_goal`・`cancel_goal`・`get_result`・`pause`・`resume`、手動区間のボタンには `resume_manual`）で許可していて、Waypoint の欄には依存しません。
- YAML は YAML 1.2 として読みます（`yaml` の既定）。lightnav の PyYAML は YAML 1.1 なので、同じ文字でも値が違うことがあります（たとえば `x: 010` は、YAML 1.2 では 10、PyYAML では 8 進数の 8）。取り込んだ点はそのまま送れるので、送ったときに位置が変わらないよう、両方で同じ値になる書き方だけを受けます。`yaml.safe_dump` が書いたファイル（`1.0e-07` などを含む）は、すべて読めます。
  - 数の欄（`x`・`y`・`arrival_radius_m`・`wait_s`・`heading_rad`・`yaw`・`stamp`・`position_std_m`）は、10 進の書き方だけ: `3`、`-2`、`+3`、`1.5`、`1.0e-07`。0 で始まる整数（`010`）、`0x`・`0o`・`0b`、`_` や `:` を含む数、小数点の無い指数（`1e-7`）、指数の符号の無いもの（`1.0e7`）、`.5`・`-.5`・`1.` は断ります（PyYAML では値が違うか、文字列になるか、確かめていない形です）。別名（`*a`）の数も断ります。
  - `arrival_action` の数は整数の書き方だけ（`2.0` は PyYAML では小数なので lightnav が断ります）。名前（`wait` など）はこれまでどおりです。
  - `profile` は、引用符の無いときは英字か `_` で始まり、英数字・`_`・`-` だけで、`yes`・`no`・`on`・`off`・`true`・`false`・`null`（大文字を含む）でない形だけ。それ以外は引用符で囲んでください（`profile: 'yes'`）。
  - `align_heading: yes` / `off` は、ここでは文字列として断ります（`true` / `false` と書いてください）。
  - 重複したキー、複数の文書（`---`）、解決できないタグ（`!!float 1`・`!foo`）、`<<` による併合は断ります。
  - `<<` による併合は、最上位の辞書と各点の辞書に `<<` のキー（引用符つきの `'<<'` も）があれば断ります。`yaml`（YAML 1.2）は併合せず `<<` をただのキーとして黙って読み飛ばしますが、lightnav の PyYAML は併合するので、到着時の行動・到達半径・`frame_id` が lightnav と黙って違ってしまうためです。欄は直接書いてください。
- mission の feedback の `state` は、`WAITING`（到着した点で待機中）と `PAUSED`（一時停止中）に説明を添えて表示します。`ALIGNING`（向き合わせ中）は「到着した点で向きを合わせています」と添えます。

書き込みスイッチを有効にし、「mission に送信」から内容と注意を確認して送信します。スイッチは再読み込みすると無効に戻ります。確認画面では Enter で送信されません。

#### 途中の点から走る（Issue #45）

「この番号の点から走る」で選んだ点から走ります。番号を FollowWaypoints の `start_index`（0 始まり）にして送ります。既定は「自動（通過した点を飛ばす）」です。

- 自動（Issue #45 の決定 4、ユーザー決定 2026-12-04）: 「mission に送信」を押したとき、ロボットの今の位置（map 座標。3D パネルと同じ map → base_link の TF）に最も近い点を探します。その点をもう通り過ぎていれば次の点から、まだなら、その点から走ります。「通り過ぎた」は、その点からロボットへの向きを、入ってくる区間（前の点→その点）と出ていく区間（その点→次の点）の両方に射影して、どちらも正のときです（1 番目の点は出ていく区間だけで決めます）。出ていく区間だけで決めると、曲がり角や折り返しの手前にいるのに通り過ぎたとみなし、角の点を飛ばすためです。最も近い点が最後の点なら、その点から走ります。番号は押した時点で 1 回だけ決め、確認画面に出した番号で送ります。
- ロボットの位置が分からない（3D パネルが開かれていない、TF が無い・古い）ときは、1 番目から走ります。確認画面の注意にもそう出します。
- 確認画面には「開始の決め方: 自動。ロボットに最も近い点は 2 番目（0.50 m）で、もう通り過ぎているため、3 番目から走ります」のように、自動で選んだ番号と理由を出します。手で選んだときは「開始の決め方: 手で選んだ番号」と出します。
- 同じ場所を 2 度通るルート（往復・8 の字・始点と終点が同じ周回）では、最も近い点だけで決めるので、別の周の点を選ぶことがあります。距離が同じなら番号の小さい点を選ぶため、多くは 1 周目の点になり、走り終えた区間を走り直します（例: 往復 (0,0)→(5,0)→(10,0)→(5,0)→(0,0) で復路の (4,0) にいると 2 番目から走り、(10,0) まで行き直す）。周回では、出発前でも最後の点が最も近くなり、最後の点から走ることがあります。走行中に送り直す（preempt）ときも同じで、後ろへ戻ることがあります。
  - 最も近い点との距離の差が 1 m 以内で、ルートに沿うと遠回りになる（いったん離れて戻ってくる。2 点の間の道のりが、ロボットを経由した距離より 1 m を超えて長い）別の点があれば、確認画面の注意に「ロボットの近くに、ほぼ同じ距離の別の点（4 番目）があります」と出します。番号を見て、違っていれば取り消して番号を選んでください。
- 番号を選ぶと、ロボットの位置に関係なく、その点から走ります。1 番目も選べます（自動で飛ばさず、最初から走りたいとき）。「自動」を選ぶと自動に戻ります。

- 飛ばす点も goal には全部入れます。lightnav は飛ばす点も含めて全点を検査するので、ビューアも全点を検査し、飛ばす点に不正な値があっても送りません。`start_index` が点の数以上なら、lightnav と同じく送りません。
- 送信の確認画面に「開始: 3 番目から（1〜2 番目の 2 点を飛ばします）」と、走り始める点とそこまでの距離を出します。途中から走るときは注意にも出します。点ごとの行動の一覧には、飛ばす点の行動は出しません。
- 手で選んだ点は、一覧を変えても同じ点を指すようについていきます（前の点を消す・並べ替え・後ろに足す）。その点を消したときと、置き換えで読み込んだときは「自動」に戻ります。
- 選んでいない（自動の）ときは、並べ替えても前に足しても自動のままで、送るときに決めます（規則 A）。
- 「前に足す」ときの走り始める点（規則 A、ユーザー決定 2026-12-04）: 走り始める点を手で選んでいたら（1 番目を選んだ場合も含む）、同じ点を指すように番号をずらします（例: 2 番目を選んでいて 2 点を前に足すと 4 番目）。選んでいなければ自動のままです。確認の画面にどちらになるかを出します。
- 送ったあとに走り始める点だけを変えても「送信済みの mission には反映されていません」を出し、確認画面に「走り始める点の変更: 前回 1 番目 → 今回 2 番目」を出します。自動で送り、今も自動なら、走り始める点は変えていないとみなします（ロボットが進めば自動で決まる番号は変わるため）。手で選んだ番号と自動を切り替えたときは、変えたとみなします。
- 選んだ点はページを開き直すと「自動」に戻ります（一覧と同じく覚えません）。

#### 読み込み方（置き換え・後ろに足す・前に足す。Issue #45）

YAML の読み込み（ブラウザのファイル・ロボットの `data/waypoints`）とゲームパッドの点の取り込みでは、「読み込み方」で「置き換え」（既定。今まで通り）、「後ろに足す」、「前に足す」を選べます。

- 足すときは、確認の画面に合計の点の数、足した点の番号、つなぎ目の 2 点の番号と距離を出します。つなぎ目が 5 m より離れていると注意を出します（間に点が無いまま、その間を走るため）。
- 足す前は最後の点で「通過」（lightnav では止まる）だった点が、足したあとに途中の点になって本当に通過になるときも、注意を出します。
- 検査は置き換えと同じです（`frame_id` が `map`、数値、点ごとの行動）。検査に通らなければ取り込みません。点の到達半径・到着時の行動はそのまま写し、番号は足したあとの一覧で付け直します。
- 取り込みは一覧に入れるだけで、送信しません。一覧が空なら、どの読み込み方でも確認なしで置き換えと同じになります。
- 読み込み方はパネルを開き直すと置き換えに戻ります。

#### ゲームパッドの点の取り込み（Waypoints パネル）

「ゲームパッドの点を取り込む」を押すと、最後に受け取った `/lightnav/gamepad_waypoints` の点（順番どおり）で、一覧を**置き換えます**（Issue #35。「読み込み方」で後ろ・前に足すこともできます。Issue #45）。到達半径はすべて 0（3D のクリックで足した点と同じ。mission の既定）です。

- 取得元が閲覧用の接続から購読します（3D パネルのスイッチとは別。3D と二重に参照しても、wire の購読は 1 つです）。書き込み用の接続は使いません。
- 一覧に点があるときは、置き換える（足す）前に確認の画面を出します。取り消せば一覧は変わりません。一覧が空なら確認なしで置き換えます。
- まだ受け取っていない・0 点・Path の frame が `map` ではない・形式を読めないときは、ボタンを押せず、理由を出します。
- 値は 3D の表示と共有する取得元から読みます。「今の wire の購読が始まってから届いた最後の値」だけで、ストアに残っている古い値は使いません。タブを開き直す（3D と Waypoints パネルを作り直す）と値は捨てられ、未受信に戻ります（transient_local の再送が届けば、また取り込めます）。
- サービスが止まった（unadvertise・切断）ときは、値があってもボタンを押せず、「ゲームパッドの waypoint のサービスが止まっています」と出します。
- ボタンの近くに「n 点・○秒前に受信」を出します（1 秒ごとに進みます）。
- 確認の画面を待っている間に、点が変わった・サービスが止まった・一覧が変わったときは、確認した内容と違うので取り込みません（理由を出します）。
- 取り込みは一覧に入れるだけで、送信しません。取り込んだ後は、今までと同じく、ドラッグ・x・y・到達半径の修正・削除ができ、送信は「mission に送信」を人が押したときだけです（書き込みのスイッチと確認画面は今までどおり）。
- 地図作り（mapping）中に登録した点は最適化前の座標なので、ずれることがあります（lightnav の `refine_waypoints` を通すと直ります）。ボタンの近くに、この注意を 1 行出します。
- `refine_waypoints` の実行はしません。Path の読み方は 3D の表示と同じ `extractPathPoints`（`src/panels/3d/pathLayer.ts`）を使い、取り込み側は `src/panels/waypoints/gamepadImport.ts` です。

3D 側の実装は `src/panels/3d/handleDrag.ts` で、`viewApi.ts` の `registerDragHandles({ handles, onPreview, onCommit, onCancel })` に点を持つパネルが登録します（Waypoints パネルが使っています）。

foxglove_bridge は action の内部の型を平らなスキーマで広告します。send_goal の要求は `goal_id` の後ろに `waypoints` と `start_index` がそのまま並び、get_result の応答は `status` の後ろに `success`・`message`・`reached_count`、feedback トピックは `goal_id` の後ろに Feedback の欄が並びます（`goal`・`result`・`feedback` という欄はありません）。ビューアは広告されたスキーマで書き・読みするので、この形に合わせます。CDR では入れ子の構造体も欄が並ぶだけなので、バイト列は ROS の型と同じです（`test/missionBridgeSchema.test.ts`）。

停止・一時停止は全タブ共通の上部バーにあり、書き込みスイッチが無効でも使えます。停止は非常停止の代わりにはなりません。再開には確認が必要です。接続が切れている場合は操作できません。閲覧先を変更した場合、書き込み用接続は作られません。ロボットを動かす操作には確認画面を出し、書き込みは既定で無効とします。

#### lightnav_sim で停止の応答時間を測る

lightnav_sim と書き込み用 bridge を起動し、点群を購読したまま waypoint を送信します。受理されて get_result を待っている間に、ブラウザの開発者ツールの WebSocket フレームで cancel_goal の要求送信から対応する応答までの時間を測ります。mission を再開して同じ条件で 10 回繰り返し、各回の時間、中央値、最大値を記録します。目安は 1 秒以内です。同じ待機中に一時停止も応答すること、goal が無い停止で ERROR_REJECTED と空の一覧が返ることも確認します。

3D パネルの「障害物を表示」（既定で ON）ではローカルの占有グリッドと stop・slow ゾーン、障害物状態を表示します。不明セルは別のスイッチ「不明セルを表示」（既定で ON）で切り替えでき、ゾーン寸法は画面で変更できます。グリッドとゾーンの表示には各フレームから表示フレームへの TF が必要です。 local_grid の値は現在 0 と 100 のみで、-1 は出ないため「不明セルを表示」は効果がありません。公開グリッドは膨張後のセルですが、ゾーン判定は膨張前のセルで行うため、赤いセルがゾーンにかかっていても占有と判定されないことがあります。

#### 走行のデバッグ表示（3D パネル）

「走行デバッグを表示」（既定で ON）が入っていると、閲覧用の接続で次を購読し、3D と文字で出します。書き込み用の接続には何も送りません。

- 3D（表示フレームへは TF で動かす）
  - 橙の矢印: `/lightnav/pose`（map）の位置と向き。
  - 緑の線: `/cmd_vel` を 2 秒続けたときの通り道（車体の前が +x）。前後の速さがほぼ 0 で角速度があるときは、通り道が点になり、代わりに紫の弧（半径 0.6 m、2 秒で回る角度、最大 1 周）を出します。
  - 回避の候補: `/lightnav/controller/arc_candidates`（base_footprint の MarkerArray）。水色 = 選ばれた候補、緑 = 実行可能、赤 = 却下。controller は購読者がいるときだけ出し（既定 2 Hz）、回避していないときは消します。
- 文字（5 秒より古い値は橙で、何秒前の値かを添える）
  - 追従: `/lightnav/follow_status` の state・active_layer・経路からのずれ・残りの距離・調停後の v と w・stuck。
  - 速度指令: `/cmd_vel`（safety gate の後）と `/lightnav/cmd_vel_raw`（controller が出した値）。両方を並べると、safety gate が止めているのかが分かります。
  - 姿勢、障害物（`/lightnav/obstacle_status` の stop・slow・最近傍、古い入力の名前）、回避の候補の本数・却下の理由・状態の文。

走行経路（`/lightnav/path`）には、`waypoint_indices` が指す点に紫の印を出します（スイッチに関係なく）。ローカルの占有グリッドとゾーンは「障害物を表示」で出ます（TF で base_footprint から表示フレームへ動かします）。走行デバッグが入っていて base_footprint（または base_link）の TF が引けないときは、占有グリッド・ゾーン・回避の候補を `/lightnav/pose` の位置と向きで置き、状態の行に「/lightnav/pose で置いています」と出します。controller も `/lightnav/pose` と base_footprint の local_grid を組み合わせて判定するので、同じ重ね方になります。

#### ゲームパッドの waypoint の表示（3D パネル）

「ゲームパッドの waypoint を表示」（既定で ON）が入っていると、閲覧用の接続で `/lightnav/gamepad_waypoints`（`nav_msgs/Path`、reliable + transient_local、frame `map`。lightnav の `gamepad-waypoints` サービスが出す）を購読し、3D に出します（Issue #33）。書き込み用の接続には何も送りません。

- 各点に黄緑の印と番号（1 始まり。画面上の大きさは一定）を出し、黄緑の線で順につなぎます。走行経路（黄）・軌跡（水色）・走行経路の waypoint の印（紫）とは別の色です。
- 登録・取り消しのたびに全点が出し直されるので、表示は届いた Path の点数に合わせて作り直します。空の Path（0 点）なら何も出しません。
- transient_local なので、購読が始まった直後に最後の 1 通が届きます。届かない（サービスが止まっている）ときは何も出さず、エラーにもしません。
- 3D の表示と Waypoints パネルの取り込みは、同じ取得元（`src/control/gamepadWaypointSource.ts`）から読みます。取得元は、閲覧用の接続の購読（参照カウント）と、「今の wire の購読が始まってから届いた最後の値」・受信時刻だけを持ちます。ストアに残っている古い値は使いません。値は、最後の参照を手放したとき、channel が無くなったとき（unadvertise・切断）、channel が変わった（購読が始まり直した）ときに捨てます。
- サービスが止まった（unadvertise・切断）と、3D の点を消します。再び advertise され、再送の 1 通が届くと戻ります。
- 表示フレームへは、走行経路と同じく Path の frame（map）からの TF で動かします。TF が無いときは隠し、状態の行に理由を出します。
- OFF にすると 3D の点を消し、この表示のための参照を手放します。取得元は参照カウントで共有されるので、Waypoints パネルが開いている間（3D と同じタブに常にあります）は、実際の購読は続きます。そのため ON に戻すと、再送を待たず、取得元が持つ値がすぐ出ます。
- Waypoints パネルへの取り込みは、次の「ゲームパッドの点の取り込み（Waypoints パネル）」を参照してください。YAML の読み込みは、前の節の「YAML の読み込み」です。

その場で回り続けるときの見方の例: 追従が `BLOCKED`・層が `LAYER_AVOID` で、`/cmd_vel_raw` が「その場旋回」、回避の候補がすべて赤なら、controller が実行可能な弧を見つけられていません。却下の理由と、障害物の行（stop・slow の占有、古い入力）、赤いセルの位置を見比べます。

### 手動走行の最大の速さ（パラメータのタブ）

パッドのスティックをいっぱいに倒したときの最大の速さ（直進 m/s・旋回 rad/s）を、走行中に変えます（[Issue #16](../../issues/16)）。

使い方:

1. 上部バーの「書き込み」のスイッチを有効にします（ページを開き直すと無効に戻ります）。
2. 「パラメータ」のタブで、直進・旋回のスライダーを動かします。最大はロボットから読んだ上限です（直進は 0.10 m/s から 0.05 刻み、旋回は 0.3 rad/s から 0.1 刻み）。
3. 「適用」を押すと確認の画面が出ます。「変える」を押すと送ります。Enter キーでは送りません。「元に戻す」で、選んだ値を今の値に戻します。
4. 今の値は 2 秒ごとに読み直します。最後に読めてから 5 秒を超えると「古い」と出て、「適用」は押せません。

送る値には必ず `type: "float64"` を付けます。foxglove_bridge は、型の印の無い `1.0` を整数として扱い、ノードが拒むためです。ロボットが拒むと「ロボットが受け付けませんでした」、12 秒返事が無いと「応答がありません」と出ます。拒まれた理由は、ブリッジが返さないので出せません。

読み書きに使うのは書き込み用の接続で、名前は `src/config.ts` の `teleopSpeedParameterNames` にあります（`scale_linear.x`・`scale_angular.yaw` は読む・書く、`scale_linear_limit.x`・`scale_angular_limit.yaw` は読むだけ）。上限の数はビューアに書いていません。

- **画面のスイッチと画面の範囲は防護ではありません。本当の上限はロボット側（tsukuchalle_drivers の teleop）です。** 範囲外の値は、ロボットが拒みます。
- **teleop を起動し直すと、設定ファイルの値に戻ります。** 画面で遅くしたあとに起動し直すと、設定ファイルの値（今は速い側）に戻り、画面で決めた値より速くなることがあります。選んだ値も変えた値も、ブラウザには覚えません（`localStorage` に書きません）。ずっと変えたいときは、設定ファイルを PR で変えます。
- ロボット側が古い（上限つきの teleop が入っていない）間は、「上限が読めません」と出て、何も送れません。
- 閲覧先を `?ws=` で変えているときは、書き込み用の接続が無いので、この画面は使えません。

### lightnav の走行の調整（パラメータのタブ）

「手動走行の最大の速さ」の下に、lightnav の走行の調整項目の区画があります（Issue #25）。ロボットから今の値を読み、入力して、確認の画面を経て変えます。

1. 上部バーの「書き込み」のスイッチを有効にします（ページを開き直すと無効に戻ります）。
2. 変えたい項目の入力欄に値を入れ、「調整を適用」を押します。確認の画面に「変更前 → 変更後」の一覧と注意が出ます。「変える」を押すと送ります。Enter キーでは送りません。「入力を戻す」で、入力した値を今の値に戻します。
3. 今の値は 3 秒ごとに、ノードごとに別の要求で読み直します。最後に読めてから 5 秒を超えた項目は「古い」と出て、その項目を含む適用はできません。ノードが 1 つ止まっていても、止まったノードの項目だけが古くなり、ほかのノードの項目は使えます。
4. 結果は項目ごとに出ます。「変えました」、または「ロボットが受け付けませんでした（今の値: …）」です。

| ノード | 項目 | 型 | 実行時に変えられる方向 |
|---|---|---|---|
| obstacle_monitor | `inflation_radius_m`（障害物を膨らませる幅） | 小数 | 大きくする方向だけ |
| obstacle_monitor | `blind_radius_m`（死角の半径） | 小数 | 大きくする方向だけ |
| obstacle_monitor | `memory_max_age_s`（観測中のセルの記憶を整理する時間） | 小数 | 大きくする方向だけ |
| obstacle_monitor | `memory_unobserved_max_age_s`（死角の障害物を忘れるまでの時間） | 小数 | 大きくする方向だけ。lightnav の新しい版にだけある（無ければ「読めていません」） |
| obstacle_monitor | `memory_max_range_m`（記憶を保つ最大の距離） | 小数 | 変えられない（表示だけ） |
| obstacle_monitor | `stop_zone_x_m` `stop_zone_y_half_m`（止まる範囲の前方の長さ・横の半幅） | 小数 | 大きくする方向だけ（0 も可。`slow_zone` 以下にする） |
| obstacle_monitor | `slow_zone_x_m` `slow_zone_y_half_m`（減速する範囲の前方の長さ・横の半幅） | 小数 | 大きくする方向だけ（0 も可。`stop_zone` 以上にする） |
| controller_node | `v_max`（経路をたどるときの最大の速さ。画面の上限は safety_gate の `v_max` の 0.8 m/s） | 小数 | どちらにも（`v_slow` 以上にする） |
| controller_node | `arc_length_m`（避ける線の長さ） | 小数 | 大きくする方向だけ |
| controller_node | `arc_candidate_count`（避ける線の本数） | 整数 | どちらにも |
| controller_node | `v_avoid`（避けているときの速さ） | 小数 | どちらにも |
| controller_node | `w_max`（旋回の最大の速さ） | 小数 | どちらにも |
| controller_node | `local_plan_enabled`（局所経路を入れるか） | 真偽値 | 変えられない（表示だけ。画面では「有効 / 無効」）。lightnav の PR #118（局所経路）の版にだけある |
| controller_node | `local_goal_distance_m`（局所経路の目標までの距離） | 小数 | どちらにも。PR #118 の版にだけある |
| controller_node | `local_plan_min_clearance_m`（局所経路が空ける最小の距離） | 小数 | 大きくする方向だけ（0 も可）。PR #118 の版にだけある |
| controller_node | `local_plan_full_speed_clearance_m`（全速に戻る障害物からの距離） | 小数 | 大きくする方向だけ。PR #118 の版にだけある |
| controller_node | `local_plan_speed_check_m`（速さを決めるために先を見る距離） | 小数 | どちらにも。PR #118 の版にだけある |
| lightnav_mission | `default_arrival_radius_m`（途中の waypoint の到達半径） | 小数 | どちらにも |
| lightnav_mission | `final_arrival_radius_m`（最後の waypoint の到達半径） | 小数 | どちらにも |

項目の表は `src/control/lightnavTuning.ts` の `tuningItems` です。名前と方向は lightweight-nav-stack の各 README とノードの検証のコードに合わせています（局所経路の項目は `feat/local-plan-layer`、PR #118 のコード。それ以外は develop）。既定値・起動時の値は、ビューアには書いていません。

- **「大きくする方向だけ」の基準は、ノードが起動したときの値です。ビューアからは読めません。** 一度大きくしたあと、起動時の値まで戻すのは通ります。起動時の値より小さい値はロボットが拒みます。画面は「今の値より小さい」というだけでは止めません（止めると、起動時の値へ戻す操作まで塞ぐため）。確認の画面に注意を出します。
- **拒まれた理由（`SetParametersResult` の `reason`）は、ビューアには届きません。** foxglove_bridge は set の結果を捨て、読み直した今の値だけを返します。画面には「受け付けませんでした」、今の値、その項目の制約、「理由はロボット側のログにあります」を出します。
- **この区画で変えた値は保存されません。ロボット側を起動し直すと、設定ファイルの値に戻ります。** 画面にも確認の画面にも書いています。設定ファイルに残すときは、次の「走行の設定を設定ファイルに保存」を使います。選んだ値も変えた値も、ブラウザには覚えません。
- 版によって無い名前（`memory_unobserved_max_age_s`、局所経路の項目）は、一緒に入った組ごとに 1 つの要求で読みます（局所経路は 2 組）。組の名前が 1 つでも無い版では、その組は「読めていません」のままです。
- **画面のスイッチと画面の範囲は防護ではありません。** 範囲と方向を最後に守るのは、ロボット側のノードです。画面の範囲は打ち間違いを防ぐためのもので、項目ごとに決めています。
- 小数には必ず `type: "float64"` を付けて送り、整数（`arc_candidate_count`）には付けません（型が合わないと、ノードが拒みます）。
- **書き込みが時間切れになったときは、「応答がありません。ロボット側では反映された可能性があります」と出し、自動で読み直します。** 読み直した今の値を確認してください。
- **`w_max` と `v_avoid` の実際の指令は、safety_gate の上限（ceiling）で頭打ちになります。** 画面の上限は、その上限に合わせています（`w_max` 0.6 rad/s、`v_avoid` 0.8 m/s。X13 の safety_gate の値で、仮の決定です）。確認の画面にも注意を出します。
- 到達半径は、waypoint ごとに半径が決まっていれば、そちらが優先されます。`w_max` は、避けるときだけでなく、経路をたどるときの旋回にも効きます。
- 閲覧先を `?ws=` で変えているときは、書き込み用の接続が無いので、この画面は使えません。

### 走行の設定を設定ファイルに保存（パラメータのタブ）

実行時の変更は nav を起動し直すと消え、「大きくする方向だけ」の値は実行時には小さくできません。この区画は、ロボット PC の lightnav の設定の置き場（`~/lightnav/config/`、コンテナの `/config/`）に、**`robot.local.yaml` を書いて**、設定を残します（Issue #27）。**`robot.yaml` は書き換えません**（リポジトリの `docker/config/robot.yaml` が持ち主で、lightweight-nav-stack の `scripts/deploy.sh` は、ロボットの `robot.yaml` がリポジトリと違うと止まるためです）。

1. 上部バーの「書き込み」のスイッチを有効にします（既定は無効。ページを開き直すと無効に戻ります）。
2. 開くと `robot.yaml` と `robot.local.yaml` を読み、項目ごとに「設定ファイルの値」（`robot.local.yaml` が `robot.yaml` に重なった、効いている値）と、どちらのファイルから来た値か（`robot.yaml` / `robot.local.yaml で上書き`）を出します。どちらにも無い項目は空欄で、「ノードの既定値で動きます」と出ます。入力欄に値を入れて「robot.local.yaml に保存」を押します。
3. 確認の画面に「変更前（今効いている値）→ 変更後」の一覧と注意が出ます。安全に関わる値（実行時には小さくできない値）を小さくする・0 にするときは、その旨が出ます。「保存する」で送ります。Enter キーでは送りません。
4. `robot.local.yaml` が既にあれば、書く前に `robot.local.yaml.bak-<UTC 日時>-viewer`（同じ秒に 2 回保存したときは `-2` を付けます）として写します。写しは新しい 20 個を残し、古いものを消します。無ければ新しく作ります（写すものはありません）。画面は、写しの名前（または「新しく作った」）と、書いた差分（unified diff）を出します。
5. 保存しても、動いているロボットにはまだ反映されません。「nav を起動し直して反映」を押すと、確認の画面（**ロボットが止まる・実行中の mission が切れる**と書いてあります）を経て、service-manager が次を順に行います。
   1. nav コンテナの中で、mission の action の goal の状態のトピック（`/lightnav/mission/follow_waypoints/_action/status`、`GoalStatusArray`）を rclpy で読みます（標準入力で渡す短いスクリプト）。goal が 1 つでも終わっていない（`ACCEPTED`・`EXECUTING`（一時停止中を含む）・`CANCELING`）なら **409 で断ります**（先に mission を止めてください）。`SUCCEEDED`・`CANCELED`・`ABORTED` だけ、または goal なし（空の一覧）のときだけ通します。このトピックは transient local なので、遅れて購読しても最後の状態が届きます。mission が一度も goal を受けていないと何も出ないので、**publisher が見えていて 3 秒待っても受信が無いときは、goal なしとみなします**。publisher が 8 秒以内に見つからない・コマンドが失敗した・時間切れ・出力が `IDLE` でない、のように**確かめられないときは、すべて断ります**。**一時停止中（`PAUSED`）の扱いはユーザー回答待ちで、仮に断っています**（goal が実行中のままなので、状態のトピックでは走行中と区別しません）。画面も、mission の feedback（`FOLLOWING` / `PLANNING` / `PAUSED`）が新しい（5 秒以内）間は、起動し直しのボタンを押せなくします（feedback が出なくなれば押せます。最後に断るのは service-manager です）。
   2. `ros2 lifecycle set /safety_gate_node deactivate`（`/cmd_vel` を止める手順）。失敗したら、起動し直さずに 409 を返します。
   3. `docker compose restart nav`。
   4. 画面が `GET /services/nav/lifecycle` を 3 秒ごとに読み、nav の 6 つのノード（obstacle_monitor、pose_adapter_node、planner_node、lightnav_mission、controller_node、safety_gate_node）がすべて `active` になったかを確かめます。compose の終了コードだけでは成功と言いません。90 秒たっても `active` でないノードがあれば、そのノードと状態を出し、「設定値がノードに拒まれた可能性があります」と知らせます。
   nav が止まっているときは 409 で断ります（先に「サービス」のタブで起動してください）。

**lightnav 側に必要な契約**（別 PR で lightweight-nav-stack に入れる）

- ファイル名と場所: nav のコンテナの `/config/robot.local.yaml`（ロボット PC の `~/lightnav/config/robot.local.yaml`）。無くてもよい（無ければ重ねない）。
- 形: `robot.yaml` と同じ「ノード名 → `ros__parameters` → 名前: 値」。viewer が書くのは、`service-manager/nav_config_items.json` の許可リストのノード（`obstacle_monitor`、`controller_node`、`lightnav_mission`）と名前だけ。
- 読み方: `robot.yaml` のあとに重ねて読み、同じ名前は `robot.local.yaml` の値が勝つ（`robot.launch.py` の各ノードで `parameters=[robot_config, robot.local.yaml]` の順）。小数は必ず小数点付きで書かれます（`1` ではなく `1.00`。ノードの double のパラメータは型違いを拒むため）。整数は `arc_candidate_count` だけで、小数点なしです。
- この対応が入っていない lightnav では、保存した値は効きません（確認の画面に書いています）。`docker-compose` の `nav` に `robot.local.yaml` のマウント（`./config/robot.local.yaml:/config/robot.local.yaml:ro`。ファイルが無いと docker がディレクトリを作るので、config ディレクトリごとのマウントが安全です）も要ります。

保存できる項目は、実行時に変えられる項目（上の表の「表示だけ」を除く）と同じです。許可リストは `service-manager/nav_config_items.json`（名前・型・範囲・小数の桁数）で、画面の項目の表（`src/control/lightnavTuning.ts`）とずれていないことを `test/navConfig.test.ts` が確かめます。safety_gate の `v_max_ceiling` `w_max_ceiling`、`local_plan_enabled`、`memory_max_range_m` などは書けません。

- **下限は付けていません（ユーザー決定 2026-12-02「別に上限とかいらないです」）。** `stop_zone_x_m` や `inflation_radius_m` などの「大きくする方向だけ」の値は、設定ファイルでは 0 にもできます（ノードの検証も 0 以上しか見ません）。0 にすると、その判定の余裕（範囲）がなくなります。確認の画面に、小さくする・0 にする旨の注意を出します。
- **service-manager が守ること。** ブラウザは、ノード名・名前・値と、読んだファイルの `sha256` だけを送ります（パスは送れません）。書くファイルは `LIGHTNAV_DIR/config/robot.local.yaml` に固定で、シンボリックリンクは断ります。型・範囲・小数の桁数を検査します（小数は小数点付きで書きます）。
- **順序の制約も保存の前に調べます。** ファイルの値はノードの実行時の検査を通らず、起動時の値になります。`stop_zone` が `slow_zone` より大きい、`v_max` が `v_slow` より小さい、のように、ノードが configure を拒む組になる保存は 400 で断ります（`robot.yaml` と `robot.local.yaml` を重ねた値で比べ、どちらにも無い値は、ノードのコードの既定値（`stop_zone_x_m` 1.0、`stop_zone_y_half_m` 0.4、`slow_zone_x_m` 2.5、`slow_zone_y_half_m` 0.6、`v_min` 0.1、`v_slow` 0.25）で比べます）。ゾーンの上限（前方 5 m、横 3 m）は、grid が既定の大きさ（8 m）の前提です。
- **`robot.local.yaml` は viewer が持ち主なので、viewer が書く形だけを読みます。** `ノード名:` / `  ros__parameters:` / `    名前: 数` の形（字下げは 0・2・4 の空白、行末のコメントと、コメント・空行は可）。引用符付きのキー、`? ` のキー、`/**` や `/ノード名` の節、タブ、同じノード・同じキーの重複、許可リストに無いノード・キー、数でない値、`---` は、読む時点で 409 にします（手で書き足すときは、この形を守ってください）。コメントと空行は保存で変わりません。`robot.yaml` は読むだけで、書き方の制限は項目ごとです（読めない項目だけが「数ではない書き方です」と出て変えられません）。
- **同じ inode のまま書き換えます。** nav のコンテナは `robot.local.yaml` を 1 ファイルでマウントする想定で、置き換えると inode がずれます。新しく作る `robot.local.yaml` と写しは、`robot.yaml` の持ち主・権限にします。書いたあとに読み直し、書いたとおりでなければ、元の内容に戻し（新しく作った場合は消し）て 502 を返します。
- **競合を検出します。** 読み取りの応答の `sha256`（`robot.yaml` と `robot.local.yaml` の両方から作ります）を保存の要求に添えます。読んだあとにどちらかが変わっていれば 409 で断ります。保存と起動し直しは、ほかのサービス操作と同じ操作のロックの中で行います（起動し直しの成否の確認は、ロックの外の別の読み取りです）。
- **値が既に効いているときは書きません。** ただし、`robot.yaml` が小数の項目を整数（`v_max: 1`）で書いているときの `1.0` は、型を直すために `robot.local.yaml` に書きます。
- **元に戻すには（復旧）。** 保存が途中で落ちたときや、保存した値で nav が起動しなくなったときは、ロボット PC の `config/` で次のいずれかを行い、nav を起動し直します。(1) `robot.local.yaml` を削除する（`robot.yaml` だけに戻ります）。(2) 最新の `robot.local.yaml.bak-<日時>-viewer` を `robot.local.yaml` に戻す。画面は使えなくなっていても構いません。
- **service-manager の compose.yaml は、`LIGHTNAV_DIR/config` だけを書き込み可でマウントします**（`robot.local.yaml` とその写しを作るため。ほかは今までどおり読み取り専用）。ロボット PC の service-manager のイメージを作り直して（`nav_config.py` と `nav_config_items.json` が入ります）、`docker compose up -d` し直してください。古い service-manager では、読み取りが 404 になり、この区画は「設定ファイルを読めていません」と出て使えません。マウントが読み取り専用のままなら、保存は 409（読み取り専用）で断ります。
- 対象は nav が読む設定だけです。localization も `robot.yaml` を読みますが、localization の反映（起動し直し）はこの区画にはありません。
- 閲覧先を `?ws=` で変えているときは、別のロボットを見ているので、この区画は使えません。

### サービス管理

`.env` の `SERVICE_MANAGER_PORT`、`DRIVERS_DIR`、`LIGHTNAV_DIR`、`BAGS_DIR` を設定します（`WAYPOINTS_DIR` は任意で、次の「waypoint の YAML の一覧と取得」）。各ディレクトリはロボット PC 上に作成済みの絶対パスを指定します。前二者はそれぞれ対象の `compose.yaml` と `.env` を含むディレクトリです。Compose が相対 bind mount をホスト側で正しく解決できるよう、管理コンテナには同じ絶対パスで読み取り専用にマウントし、`--project-directory` を指定します。対象プロジェクトの `.env` を Compose が読みます。

サービス管理は Docker ソケットを扱うため、**root と同等の権限**を持ちます。管理 API はループバックだけで待ち受け、nginx の `/api/services` は Host と Origin の許可リストで制限します。GET で Origin が無い場合は Referer の origin を検査し、どちらも無ければ拒否します。cross-site の要求も拒否します。許可リストに登録するのは信頼できる接続先だけにしてください。書き込みスイッチは既定で無効で、各操作に確認画面が出ます。画面の停止は非常停止ではありません。

#### waypoint の YAML の一覧と取得（読み取り専用、Issue #39）

service-manager は、ロボット PC の lightnav の `data/waypoints/`（`gamepad_waypoints` や `record_waypoints` の出力）を読むだけの API を持ちます。書き込み・削除はありません（GET 以外は 405）。nginx の `/api/services/` の下にあるので、nginx の設定は変わりません。

| 要求 | 応答 |
|---|---|
| `GET /api/services/waypoints` | `{"files": [{"name", "size_bytes", "modified_at"}]}`。名前の新しい順（`gamepad_<日付>_<時刻>.yaml` は日時順）、最大 200 件 |
| `GET /api/services/waypoints/<name>` | `{"name", "size_bytes", "text"}`。`text` はファイルの中身そのまま（UTF-8） |

- 場所は `.env` の `WAYPOINTS_DIR` です。空なら `LIGHTNAV_DIR/data/waypoints`（lightnav の compose が `./data:/data` で作る場所）です。
- **既定の場所（`WAYPOINTS_DIR` が空）では、準備は要りません。** `LIGHTNAV_DIR` は丸ごと読み取り専用でマウントされているので、この場所はもともと service-manager から見えています。無くても service-manager は起動し（走行・nav・自己位置の起動と停止も使えます）、一覧の API が 409（ディレクトリが無い）を返します。あとで lightnav が作れば、再起動せずに見えます。
- **`WAYPOINTS_DIR` を指定したときだけ**、compose はその場所を同じパスで読み取り専用にマウントします（compose はマウントを条件で外せないので、空のときは `LIGHTNAV_DIR` を使われない場所に読み取り専用で重ねるだけです）。このマウントは `create_host_path: false` なので、**指定した場所が無いと service-manager の起動が止まります。起動の前に `mkdir -p <WAYPOINTS_DIR>` を、lightnav を動かすユーザーで実行してください。** root 所有で作らせないための設定です（lightnav は一般ユーザーで動くため、root 所有だと `gamepad_waypoints` が書けなくなります）。また、このマウントは起動したときのディレクトリを掴み続けるので、指定した場所を移したり作り直したりしたときは、service-manager を再起動するまで古いほうの中身が見えます。
- ブラウザが送るのは名前だけで、パスは送りません。名前は `[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}` に `.yaml` か `.yml` が付いた形だけを受け、`..`・`/`・`\`・`%`・先頭の `.`・絶対パスは 400（パスの区切りが 2 つ以上あるものは 404）です。
- ファイルは `O_NOFOLLOW` で開くので、シンボリックリンクは（ディレクトリの中を指すものも）追いません。ディレクトリ・名前つきパイプ・通常のファイルでないもの、1 MiB を超えるもの、UTF-8 でないものは 409 で断ります。一覧はシンボリックリンクと通常のファイルでないものを出しません。
- ディレクトリが無いときは、作らずに 409 を返します。

#### localization のモードと設定

「サービス」のタブの localization では、起動の前にモードと設定ファイルを選びます。選んだ内容は確認画面にも出ます。起動後は、今動いているモードと設定を表示します。

| 選ぶもの | 識別子 | 意味（lightweight-nav-stack の `LIGHTNAV_LOCALIZATION_*`） |
|---|---|---|
| モード | `localization`（既定） | 自己位置推定。`LIGHTNAV_LOCALIZATION_MODE=localization` |
| モード | `mapping` | 地図作成。`LIGHTNAV_LOCALIZATION_MODE=mapping` |
| 設定 | `robot`（既定） | 屋外 GNSS あり。`LIGHTNAV_LOCALIZATION_PARAMS=/config/robot.yaml` |
| 設定 | `outdoor_nognss` | 屋外 GNSS なし。`/config/localization_outdoor_nognss.yaml` |
| 設定 | `indoor` | 室内。`/config/localization_indoor.yaml` |

- **地図作成の地図は、止めても `data/map` を上書きしません**（lightweight-nav-stack#134、PR #136 から）。`data/maps/<名前>/` に別に保存し、止めるときに「上書きする」を選んだときだけ `data/map` を置き換えます（次の「地図の名前・上書きと保存した地図」）。画面の注意書きと、起動・停止の確認画面に出ます。停止は Compose の SIGINT と猶予時間を使い、地図の保存を待ちます（lightnav の README では、停止だけでは `save_map` は呼ばれず、ループ閉じ込みなしの地図が保存されます。ループを閉じた地図が要るときは、止める前に `save_map` を呼びます。次の「止める前の save_map」の画面の操作で呼べます）。
- 画面（ブラウザ）が送るのは識別子だけです。サーバ（`service-manager/manager.py`）が許可リストで環境変数に変換し、`docker compose up -d --no-deps localization` に渡します。パスや任意の文字列は受け付けません。不正な値は 400 で拒否します。
- 稼働中の localization に起動を求めると 409 で拒否します。モードや設定を変えるときは、先に停止してください（起動し直しで動いている地図作成が止まるのを防ぐためです）。
- 今動いているモードと設定は、コンテナの起動引数（`mode:=`、`params_file:=`）から読み取ります。許可リストに無い値（手で起動した設定など）は「不明」と表示します。
- 選択肢のファイルは、ロボット PC の lightnav の Compose がコンテナにマウントしているものだけが使えます。`robot.yaml` と `localization_indoor.yaml` は lightweight-nav-stack の `docker/compose.yaml` が、`localization_outdoor_nognss.yaml` は現地の `compose.override.yaml`（lightweight-nav-stack の `docker/config/field/` に例があります）がマウントします。マウントが無い設定を選ぶと、コンテナの中に設定ファイルが無いので localization は正常に動きません（起動の要求は成功と表示されることがあります）。
- 画面の選択は、ブラウザには覚えません。ページを開き直すと既定（自己位置推定、屋外 GNSS あり）に戻ります。

#### 止める前の save_map（ループ閉じ込み付きの保存）

地図作成（`mapping`）の localization は、止める前に必ず `save_map` を通します（ユーザー決定 2026-12-02）。止めるときの確認画面のボタンは「ループクロージャ付きで保存してから止める」で、押すと次の順に進みます。

1. service-manager が lightnav の `/localization_node/save_map`（`std_srvs/srv/Trigger`）を呼びます。コンテナの中で `docker compose exec -T localization bash -lc 'timeout -s KILL 900 ros2 service call ...'` を実行します（新しい依存は入れていません）。
2. 保存の間、画面は 2 秒ごとに状態を読み、経過の秒数を出します。lightnav は、ループ閉じ込みの間（Mac で 3 分強）、位置も状態も出しません。**機体を止めてから**実行してください。保存の間は、このサービスの停止ボタンは押せず、API も 409 で断ります（途中で止めると、ループ閉じ込みの地図が残りません）。
3. 成功したら、lightnav の応答（保存したキーフレーム数、ループの本数、秒数）を出し、続けて停止を送ります。lightnav は `save_map` が成功したあとの停止では保存し直さないので、ループを閉じた地図が残ります。
4. 失敗・時間切れのときは、勝手に止めません。画面が理由を出し、「ループなしで止める」（止めると、ループ閉じ込みなしの保存になります）か「止めない」（地図作成は続きます。もう一度止めるときに、保存をやり直せます）を選ばせます。時間切れのときは、「ノードは保存を続けている可能性があります。今止めると停止時の保存（45 秒）に切り替わり、ループ閉じ込みの途中なら、その前の段階の地図が残ります」という警告を添えます。
5. 保存が済んでいる（成功した）ときは、確認画面のボタンは「停止」で、保存を繰り返さずに止めます。
6. localization モードの停止は変わりません。

- **ループ閉じ込みは、設定ファイルの `loop_closure_enabled` が `true` のときだけ行われます。** lightnav の既定は `false` です。`false` のときも `save_map` は成功しますが、応答に `loop closures: off` と出て、画面は「ループ閉じ込みは行われませんでした」と添えます。使う設定ファイル（`robot.yaml` など）で有効にしてください。
- 呼ぶ前に、`/localization_node/save_map` が `SAVE_MAP_SERVICE_WAIT_SECONDS`（10 秒）以内に見つかるかを確かめます（コンテナの中の `rclpy` の `wait_for_service`）。見つからなければ（ノードが起動の途中・configure に失敗・save_map の無い古いイメージ）、すぐ失敗にします（`ros2 service call` は、サービスが無いと無期限に待つため）。失敗なので、「ループなしで止める」を選べます。
- 待つ上限は service-manager の定数 `SAVE_MAP_TIMEOUT_SECONDS`（900 秒）です。ノードの応答がこれを超えると、呼び出しはコンテナの中で打ち切られ、失敗として扱います。時間切れは、コンテナの中の `timeout`（終了コード 124 または 137）だけを、時間切れ（`timed_out: true`）とみなします。`docker compose exec` 自体が 137 で終わった（コンテナが外から止められた）ときは、時間切れではなく失敗です。**打ち切っても、ノードは保存を続けている可能性があります**（そのあとに止めると、停止時の保存の制限時間 45 秒で、最後に終わった段階の地図が残ります）。
- 停止の 1 回の要求の中で待たず、保存を別の要求（バックグラウンド）にしているのは、nginx の読み取りの制限（180 秒）より保存が長くなりうるためです。保存の間も、ほかのサービスの操作は待たされません（サーバは、保存の呼び出しの間、操作のロックを持ちません。画面も、塞ぐのは localization の行だけで、drive・nav などの操作と 2 秒ごとの状態の更新は続きます。保存の進行は localization の行に出ます）。
- 保存の状態は service-manager のメモリにだけあります（service-manager を再起動すると消えます）。localization を起動・停止すると消えます。ページを開き直しても、保存中なら進行が出ます。
- 保存を始められるのは、動いていて、モードが `mapping` と分かる localization だけです（手で起動してモードが不明なものは、409 で断ります）。

nav の API（nginx の `/api/services` の先）: `GET /services/nav/config` は、許可リストの項目の、効いている値（`values`: ノード名 → 名前 → 数、どちらのファイルにも無ければ `null`）、値の出どころ（`sources`: `robot.yaml` / `robot.local.yaml` / `null`）、読んだファイルの `sha256`、`robot.yaml` が編集できない書き方の項目（`unreadable`）、書き込めるか（`writable`）を返します。`POST /services/nav/config` は本文 `{"base_sha256": "<GET の sha256>", "changes": [{"node": "...", "name": "...", "value": <数>}]}`（`Content-Type: application/json`、4096 バイトまで。400: 許可リスト・範囲・順序・桁数の違反、409: ファイルが読んだあとに変わった・`robot.local.yaml` が viewer の形でない・読み取り専用・`robot.yaml` が無い）で、`{"ok": true, "backup": "<写しの名前。新しく作ったときは null>", "is_created": <bool>, "sha256": "<新しいハッシュ>", "diff": "<robot.local.yaml の unified diff>", "changes": [{"node", "name", "before", "before_source", "after"}]}` を返します。`POST /services/nav/restart`（本文なし）は、mission が `FOLLOWING` / `PLANNING` のとき・確かめられないとき・nav が止まっているとき・safety_gate を deactivate できないときは 409、そうでなければ safety_gate を deactivate してから `docker compose restart nav` を行い 200 を返します（ノードが active になったかは、この応答では分かりません）。`GET /services/nav/lifecycle` は、nav の 6 つのノードの lifecycle の状態（`nodes`: 名前 → `active` など、読めなければ `null`）と `all_active` を返します。

#### 地図の名前・上書きと保存した地図（lightweight-nav-stack#134）

地図作成（`mapping`）で動いている localization の行に、「名前」の欄と「上書きする」（既定は外す）を出します（保存が済むと消えます）。止めるときの保存は、lightnav の `/localization_node/save_map_with_options`（`lightnav_msgs/srv/SaveMap`）を同じ流れ（バックグラウンド・2 秒ごとに状態を読む）で呼びます。

| 選び方 | 保存先 |
| --- | --- |
| 名前を入れる | `data/maps/<名前>/`。名前は英数字・`-`・`_` の 1〜64 文字（lightnav と同じ規則）。同じ名前があれば、service-manager が保存の前に 409 で断ります（失敗の確認で「ループなしで止める」を勧めないため）。画面はその理由を出し、停止しません |
| 名前が空 | `data/maps/map-YYYYMMDD-HHMM/`（日時はコンテナの時刻） |
| 上書きする | `data/map` を置き換えます。今の `data/map` は `data/maps/map-<日時>-replaced/` に移します（消しません）。名前の欄は使えなくなります |

- 確認画面に保存先を出し、結果には lightnav が返す `saved_directory` を添えます。
- 保存に失敗して「ループなしで止める」を選ぶと、停止時の保存（lightnav の既定、日時の名前で別に保存）になり、名前と「上書きする」は使われません。確認画面にそう出します。

サービスのタブの「保存した地図」で「地図の一覧を読み込む」を押すと、`data/maps/` の地図を新しい順に出します（読むだけ。書き込みのスイッチは要りません）。退避した地図（`*-replaced`）と、`map.pcd`・`map.yaml` が無いものは、その旨を添えます。作業中の隠しディレクトリ（`.saving-*`・`.using-*`）、シンボリックリンク、lightnav が断る名前は出しません。

「この地図を使う」は、lightnav の `/localization_node/use_map`（`lightnav_msgs/srv/UseMap`）を呼び、選んだ地図を `data/map` に入れて読み直します（今の `data/map` は `-replaced` に退避）。

- 押せるのは、書き込みのスイッチが入っていて、localization が自己位置推定（`localization` モード）で動いているときだけです。**地図作成中は押せず、service-manager も 409 で断ります。** `map.pcd` が無い地図も押せません。
- 確認画面を必ず出します（走行中は使わない、読み直したあとは初期位置を設定し直す）。
- service-manager は応答を待ちます（コンテナの中の上限は 120 秒。nginx の 180 秒より前に終わります）。操作のロックは、呼ぶ前の確かめ（localization が自己位置推定で動いているか）の間だけ持ちます。呼んでいる間は、localization の起動・停止と、もう 1 つの「この地図を使う」を 409 で断ります。drive・teleop などほかのサービスの操作は待たされません（保存と同じ考え方です）。

API: `GET /services/maps` は `{"maps": [{"name", "modified_at", "is_replaced", "has_map_pcd", "has_map_yaml"}]}`（更新時刻の新しい順、最大 200 件。GET 以外は 405、`data/maps` が無ければ 409）。場所は `LIGHTNAV_DIR/data/maps` に固定です（lightnav の `saved_maps_dir` が既定のときの場所）。`POST /services/localization/save_map` の本文は任意で、付けるときは `{"name": "<名前か空>", "overwrite": true | false}`（この 2 つだけ。名前と `true` は一緒に使えません）。本文なしは今までどおり `~/save_map`（Trigger）です。`save_map` の状態には `saved_directory` が付きます。`POST /services/localization/use_map` は本文 `{"name": "<名前>"}` で、成功は 200 と `{"ok": true, "message", "replaced_directory"}`、lightnav が断ったとき・動いていない・地図作成中は 409、呼べなかった・時間切れは 502 です。

書き込み用の foxglove_bridge の許可リスト（tsukuchalle_description）は変えていません。ビューアはこの 2 つのサービスを bridge では呼ばず、service-manager がコンテナの中で `ros2 service call` を呼ぶためです。

API（nginx の `/api/services` の先）: `POST /services/localization/start` は本文に `{"mode": "<識別子>", "params": "<識別子>"}`（`Content-Type: application/json`、`mode` と `params` の 2 つだけ）が必須です。`POST /services/localization/stop` の本文は任意で、付けるときは `{"without_loop_closure": true | false}`（`Content-Type: application/json`、この 1 つだけ）です。他のサービスの操作は本文を付けません。`GET /services` の localization には `mode` と `params`（動いていないときは `null`）が付きます。`POST /services/localization/save_map`（本文なし）は、保存をバックグラウンドで始めて 202 を返します（動いていない・`mapping` でない・保存中は 409）。結果は `GET /services` の localization の `save_map`（`state`: `idle` / `running` / `succeeded` / `failed`、`message`、`loop_closures`（`"off"`、本数の文字列、不明は `null`）、`elapsed_seconds`）で読みます。**`mapping` で動いている localization への `POST /services/localization/stop` は、直近の `save_map` が成功していなければ 409 で断ります**（本文の `error` に理由。保存中、保存が済んでいない、直近が失敗、のどれか）。直近の `save_map` が失敗・時間切れのときだけ、`{"without_loop_closure": true}` で止められます（ループ閉じ込みなしの保存になります）。保存を呼ぶ前や保存中は、このフラグがあっても 409 です。`localization` モードやモードが不明な localization、動いていない localization の停止は、これまでどおり本文なしで止まります。`save_map` の `timed_out` は、待つ上限を超えたときに `true` です。保存したあとに localization が外から（ターミナルなどで）起動し直されたときは、そのコンテナの結果ではないので、保存の状態は `idle` に戻ります。以前の `localization_mapping` と `localization_localization` は無くなりました（ビューアの画面と service_manager を同じ版にしてください）。

rosbag は固定トピックを `BAGS_DIR` に記録し、停止時は SIGINT で終了を待ちます。記録には drivers のイメージが必要です。

記録するトピック（`service-manager/manager.py` の `TOPICS`。画面からは変えられません）:

| トピック | 出どころ |
|---|---|
| `/tf` `/tf_static` | 各ノード |
| `/wheel/odom` `/wheel/motor_states` | tsukuchalle_drivers（`motor_states` は各モーターの回転速度・電流・角度の生データ） |
| `/joint_states` | tsukuchalle_description |
| `/joy` `/cmd_vel` `/cmd_vel_teleop` `/cmd_vel_mux` | 操縦入力と駆動への指令 |
| `/velodyne_points` | tsukuchalle_drivers |
| `/fix` `/fix_all` `/nmea` `/rtk/fix` `/rtk/fix_all` | datagnss-ma10p-ros2 |
| `/imu/data_raw` `/imu/data` `/imu/odom` `/imu/localization/odom` `/imu/stationary` `/imu/temperature` | spresense-imu-ros2 |
| `/diagnostics` `/system/low_battery` | 各ノード、host_monitor |
| `/lightnav/localization/odom` `/lightnav/localization/map_cloud` `/lightnav/localization/path` `/lightnav/pose` `/lightnav/local_grid` | lightweight-nav-stack |

- 容量は `/velodyne_points` が大半で、およそ 15 MB/s（1 時間で約 55 GB）です。記録の前に `BAGS_DIR` の空きを確かめてください。
- drivers のイメージに型が無いトピックは記録できないので入れていません（`lightnav_msgs` の status、`/velodyne_packets`）。
- 記録の開始時に出ていないトピックは、出始めてから記録されます。`/wheel/motor_states` は、これを出す版の drivers がロボット PC に入っているときだけ記録されます。

サービス管理の単体試験は `python3 -m unittest discover -s service-manager` で実行します。現在の CI にはこの試験が含まれていません。
