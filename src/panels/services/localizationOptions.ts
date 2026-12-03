// localization サービスの起動時に選べる値。
// ここにある識別子だけをサーバ（service-manager/manager.py）へ送る。ファイルのパスや環境変数の値は送らない。
// サーバの LOCALIZATION_MODES / LOCALIZATION_PARAMS_FILES と同じ並びに保つ。

export const localizationModeOptions = [
  { id: "localization", label: "自己位置推定" },
  { id: "mapping", label: "地図作成" },
] as const;

export const localizationParamsOptions = [
  { id: "robot", label: "屋外 GNSS あり（robot.yaml）" },
  { id: "outdoor_nognss", label: "屋外 GNSS なし（localization_outdoor_nognss.yaml）" },
  { id: "indoor", label: "室内（localization_indoor.yaml）" },
] as const;

export type LocalizationModeId = (typeof localizationModeOptions)[number]["id"];
export type LocalizationParamsId = (typeof localizationParamsOptions)[number]["id"];
export type LocalizationSelection = { mode: LocalizationModeId; params: LocalizationParamsId };

// 画面を開いた直後の選択。lightweight-nav-stack の compose.yaml の既定と同じ。地図作成は既定にしない。
export const defaultLocalizationSelection: LocalizationSelection = { mode: "localization", params: "robot" };

// lightweight-nav-stack#134 から、地図作成の保存（止めたときの保存を含む）は data/map を上書きしない。
export const mapSaveNotice = "地図作成の地図は data/maps/<名前>/ に別に保存し、data/map は上書きしません（止めるときに「上書きする」を選んだときだけ置き換えます）。";

export function findModeLabel(identifier: unknown): string | undefined {
  return localizationModeOptions.find((option) => option.id === identifier)?.label;
}

export function findParamsLabel(identifier: unknown): string | undefined {
  return localizationParamsOptions.find((option) => option.id === identifier)?.label;
}

export function isLocalizationModeId(value: unknown): value is LocalizationModeId {
  return localizationModeOptions.some((option) => option.id === value);
}

export function isLocalizationParamsId(value: unknown): value is LocalizationParamsId {
  return localizationParamsOptions.some((option) => option.id === value);
}

// 動いている localization のモードと設定の表示。サーバが識別子を返せなかった値（手で起動した設定など）は「不明」にする。
export function describeRunningLocalization(mode: unknown, params: unknown): string {
  return `モード: ${findModeLabel(mode) ?? "不明"} / 設定: ${findParamsLabel(params) ?? "不明"}`;
}
