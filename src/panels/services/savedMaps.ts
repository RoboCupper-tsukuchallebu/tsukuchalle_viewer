// 保存した地図（lightnav の data/maps/<名前>/、lightweight-nav-stack#134）の一覧と「この地図を使う」。
// 一覧は service-manager/manager.py の GET /services/maps、使うのは POST /services/localization/use_map。その形に保つ。

export type SavedMap = {
  name: string;
  /** ディレクトリの更新時刻（UTC、ISO 8601）。 */
  modifiedAt: string;
  /** 上書きの保存や「この地図を使う」で data/map から退避した地図（<日時>-replaced）。 */
  isReplaced: boolean;
  hasMapPcd: boolean;
  hasMapYaml: boolean;
};

export type UseMapResult = { message: string; replacedDirectory: string | null };

/** localization の行の状態のうち、「この地図を使う」が要るもの。 */
export type LocalizationRunState = { running: boolean; mode?: string | null };

// lightnav の describe_invalid_saved_map_name と同じ規則。service-manager も同じ名前だけを返す。
const savedMapNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

function parseSavedMap(value: unknown): SavedMap | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const { name, modified_at: modifiedAt, is_replaced: isReplaced, has_map_pcd: hasMapPcd, has_map_yaml: hasMapYaml } = record;
  if (typeof name !== "string" || typeof modifiedAt !== "string") return null;
  if (typeof isReplaced !== "boolean" || typeof hasMapPcd !== "boolean" || typeof hasMapYaml !== "boolean") return null;
  return { name, modifiedAt, isReplaced, hasMapPcd, hasMapYaml };
}

/** GET /api/services/maps の本文を読む。形が違えば null。lightnav が断る名前の項目は除く（送れないため）。 */
export function parseSavedMapList(value: unknown): SavedMap[] | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const maps = (value as Record<string, unknown>)["maps"];
  if (!Array.isArray(maps)) return null;
  const parsed = (maps as unknown[]).map(parseSavedMap);
  if (parsed.some((map) => map === null)) return null;
  return (parsed as SavedMap[]).filter((map) => savedMapNamePattern.test(map.name));
}

export function describeSavedMap(map: SavedMap): string {
  const notes = [
    ...(map.isReplaced ? ["退避した地図"] : []),
    ...(map.hasMapPcd ? [] : ["map.pcd がありません"]),
    ...(map.hasMapYaml ? [] : ["map.yaml がありません"]),
  ];
  return `${map.name}（更新 ${map.modifiedAt}）${notes.length > 0 ? ` / ${notes.join(" / ")}` : ""}`;
}

/** 「この地図を使う」を押せない理由。押せるなら null。最後に断るのは service-manager と lightnav。 */
export function describeUseMapAvailability(localization: LocalizationRunState | undefined): string | null {
  if (localization === undefined) return "localization の状態を取得できていません。";
  if (!localization.running) return "localization が止まっています。自己位置推定（localization モード）で起動してから使えます。";
  if (localization.mode === "mapping") return "地図作成中は使えません。地図作成を止めて、自己位置推定で起動してから使えます。";
  if (localization.mode !== "localization") return "localization のモードが分かりません。自己位置推定で起動し直してから使えます。";
  return null;
}

/** POST /api/services/localization/use_map が 200 で返す本文を読む。形が違えば null。 */
export function parseUseMapResponse(value: unknown): UseMapResult | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record["ok"] !== true || typeof record["message"] !== "string") return null;
  const replacedDirectory = record["replaced_directory"];
  return { message: record["message"], replacedDirectory: typeof replacedDirectory === "string" && replacedDirectory !== "" ? replacedDirectory : null };
}
