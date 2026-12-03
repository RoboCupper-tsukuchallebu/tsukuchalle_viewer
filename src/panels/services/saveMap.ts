// localization（mapping）を止める前の save_map（ループ閉じ込み付きの保存）の状態。
// service-manager/manager.py の GET /services にある `save_map` と同じ形に保つ。

export type SaveMapState = "idle" | "running" | "succeeded" | "failed";

export type SaveMapStatus = {
  state: SaveMapState;
  /** lightnav の応答の message。まだ無いときは null。 */
  message: string | null;
  /** "off" はノードがループを閉じなかったとき。数字は閉じた本数。応答が言わなければ null。 */
  loopClosures: string | null;
  /** 応答を待つ上限を超えたとき。ノードはまだ保存を続けているかもしれない。 */
  timedOut: boolean;
  elapsedSeconds: number | null;
  /** lightnav が言う地図の場所（save_map_with_options のとき）。失敗でも、書けた地図があればその場所。無ければ null。 */
  savedDirectory: string | null;
};

/** 保存の選び方（lightweight-nav-stack#134）。名前が空なら日時の名前。上書きと名前は一緒に使わない。 */
export type SaveMapOptions = { name: string; overwrite: boolean };

export const defaultSaveMapOptions: SaveMapOptions = { name: "", overwrite: false };

// lightnav の describe_invalid_saved_map_name と同じ規則。service-manager も同じ検査をする。
const savedMapNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

/** 使えない名前なら理由、使えれば null。空は日時の名前になるので使える。 */
export function describeInvalidSavedMapName(name: string): string | null {
  if (name === "" || savedMapNamePattern.test(name)) return null;
  return "名前に使えるのは英数字・-・_ だけで、64 文字までです。";
}

export function isDefaultSaveMapOptions(options: SaveMapOptions): boolean {
  return options.name === "" && !options.overwrite;
}

export function describeSaveMapDestination(options: SaveMapOptions): string {
  if (options.overwrite) return "保存先: data/map を上書きします。今の data/map は data/maps/map-<日時>-replaced/ に移します（消しません）。";
  if (options.name === "") return "保存先: data/maps/map-<日時>/ に別に保存します（名前が空なので日時の名前）。data/map は変えません。";
  return `保存先: data/maps/${options.name}/ に別に保存します。同じ名前があれば保存しません。data/map は変えません。`;
}

export const saveMapPollIntervalMilliseconds = 2000;
// 状態を続けて取れなかったら、待つのをやめる（止めはしない）。
export const saveMapMaxConsecutivePollFailures = 5;

export const saveMapStopLabel = "ループクロージャ付きで保存してから止める";
export const saveMapFlowNotice = "止める前に、ループクロージャ付きで保存します（save_map）。保存が成功してから止めます。";
export const saveMapTimeoutWarning = "時間切れです。ノードは保存を続けている可能性があります。今止めると、停止時の保存（制限 45 秒）に切り替わり、ループ閉じ込みの途中なら、その前の段階の地図が残ります。";
export const saveMapRequirementNotice = "ループ閉じ込みは、設定ファイルの loop_closure_enabled が true のときだけ行われます。";
export const saveMapWaitNotice = "保存の間は位置も状態も出ません（数分かかります）。機体を止めてから実行してください。保存が終わるまで止めません。";
export const loopClosureOffNotice = "ループ閉じ込みは行われませんでした（設定の loop_closure_enabled が false です）。";

const saveMapStates: readonly string[] = ["idle", "running", "succeeded", "failed"];

function isSaveMapState(value: unknown): value is SaveMapState {
  return typeof value === "string" && saveMapStates.includes(value);
}

/** 画面が受け取る値を検査する。形が違えば null（古い service-manager など）。 */
export function parseSaveMapStatus(value: unknown): SaveMapStatus | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!isSaveMapState(record["state"])) return null;
  const message = record["message"];
  const loopClosures = record["loop_closures"];
  const elapsedSeconds = record["elapsed_seconds"];
  const savedDirectory = record["saved_directory"];
  return {
    timedOut: record["timed_out"] === true,
    state: record["state"],
    message: typeof message === "string" ? message : null,
    loopClosures: typeof loopClosures === "string" ? loopClosures : null,
    elapsedSeconds: typeof elapsedSeconds === "number" && Number.isFinite(elapsedSeconds) ? elapsedSeconds : null,
    savedDirectory: typeof savedDirectory === "string" && savedDirectory !== "" ? savedDirectory : null,
  };
}

/** GET /services の本文から localization の save_map を取り出す。 */
export function findSaveMapStatus(services: unknown, localizationId: string): SaveMapStatus | null {
  if (!Array.isArray(services)) return null;
  for (const service of services as unknown[]) {
    if (typeof service !== "object" || service === null) continue;
    const record = service as Record<string, unknown>;
    if (record["id"] === localizationId) return parseSaveMapStatus(record["save_map"]);
  }
  return null;
}

export function describeSaveMapProgress(status: SaveMapStatus): string {
  const elapsed = status.elapsedSeconds === null ? "" : `（経過 ${String(status.elapsedSeconds)} 秒）`;
  return `地図を保存しています${elapsed}。位置も状態も出ません。`;
}

export function describeSaveMapOutcome(status: SaveMapStatus): string {
  if (status.state === "succeeded") {
    const notice = status.loopClosures === "off" ? ` ${loopClosureOffNotice}` : "";
    const destination = status.savedDirectory === null ? "" : ` 保存先: ${status.savedDirectory}`;
    return `地図を保存しました: ${status.message ?? ""}${destination}${notice}`;
  }
  if (status.state === "failed") {
    const written = status.savedDirectory === null ? "" : ` 書けた地図: ${status.savedDirectory}`;
    return `地図の保存に失敗しました: ${status.message ?? "理由は不明です"}${written}`;
  }
  return "";
}

/** サービスの行に出す、保存の状態の 1 行。idle は出さない。 */
export function describeSaveMapRow(status: SaveMapStatus | null): string | null {
  if (status === null || status.state === "idle") return null;
  return status.state === "running" ? describeSaveMapProgress(status) : describeSaveMapOutcome(status);
}
