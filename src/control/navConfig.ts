import {
  formatTuningInputText,
  formatTuningValue,
  roundToItemDigits,
  tuningItems,
  validateTuningInput,
  parseTuningInput,
  type TuningItem,
} from "./lightnavTuning.ts";

/**
 * lightnav の設定ファイル（robot.yaml）への保存（Issue #27）。
 * 保存できる項目は、実行時に変えられる項目（表示だけの項目を除く）と同じ。service-manager の許可リスト
 * （service-manager/nav_config_items.json）と一致させる（test/navConfig.test.ts が突き合わせる）。
 * 範囲・順序の制約を最後に守るのは service-manager で、ここの検査は防護ではない。
 */
export const savableItems: readonly TuningItem[] = tuningItems.filter((item) => item.direction !== "read-only");

export type NavConfigSnapshot = {
  /** 読んだファイルの sha256。保存はこの値を添え、違えば（読んだあとに変わっていれば）service-manager が断る。 */
  readonly sha256: string;
  /** ファイルが設定している値（ブリッジでの名前 → 値）。ファイルに無い項目は入らない。 */
  readonly values: ReadonlyMap<string, number>;
  /** ファイルの書き方が編集できない項目（ブリッジでの名前）。 */
  readonly unreadableNames: ReadonlySet<string>;
  readonly isWritable: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parameterNameOf(node: string, name: string): string {
  return `/${node}.${name}`;
}

/** GET /services/nav/config の本文を検査して取り込む。形が違えば null（古い service-manager など）。 */
export function parseNavConfigSnapshot(body: unknown): NavConfigSnapshot | null {
  if (!isRecord(body) || typeof body["sha256"] !== "string" || !/^[0-9a-f]{64}$/.test(body["sha256"]) || !isRecord(body["values"])) {
    return null;
  }
  const values = new Map<string, number>();
  for (const [node, nodeValues] of Object.entries(body["values"])) {
    if (!isRecord(nodeValues)) {
      return null;
    }
    for (const [name, value] of Object.entries(nodeValues)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        values.set(parameterNameOf(node, name), value);
      }
    }
  }
  const unreadable = body["unreadable"];
  const unreadableNames = new Set<string>(
    Array.isArray(unreadable)
      ? (unreadable as unknown[]).filter((entry): entry is string => typeof entry === "string").map((entry) => {
          const separator = entry.indexOf(".");
          return parameterNameOf(entry.slice(0, separator), entry.slice(separator + 1));
        })
      : [],
  );
  return { sha256: body["sha256"], values, unreadableNames, isWritable: body["writable"] === true };
}

export type NavConfigChange = {
  readonly item: TuningItem;
  /** ファイルの今の値。ファイルに無ければ null（ノードの既定値で動いている）。 */
  readonly before: number | null;
  readonly after: number;
};

export type NavConfigChangeRequest = {
  readonly inputErrors: ReadonlyMap<string, string>;
  readonly changes: readonly NavConfigChange[];
};

/** 触った入力欄の文字とファイルの値から、保存する項目を作る。ファイルの値と同じ項目は入らない（ファイルに無い項目は、入れれば追記になる）。 */
export function buildNavConfigChangeRequest(inputTexts: ReadonlyMap<string, string>, snapshot: NavConfigSnapshot): NavConfigChangeRequest {
  const inputErrors = new Map<string, string>();
  const changes: NavConfigChange[] = [];
  for (const item of savableItems) {
    const text = inputTexts.get(item.parameterName);
    if (text === undefined) {
      continue;
    }
    if (snapshot.unreadableNames.has(item.parameterName)) {
      inputErrors.set(item.parameterName, "ファイルの書き方が数ではないので、画面からは変えられません");
      continue;
    }
    const errorText = validateTuningInput(item, text);
    if (errorText !== null) {
      inputErrors.set(item.parameterName, errorText);
      continue;
    }
    const before = snapshot.values.get(item.parameterName) ?? null;
    const after = roundToItemDigits(item, parseTuningInput(text) ?? 0);
    if (before === null || after !== roundToItemDigits(item, before)) {
      changes.push({ item, before, after });
    }
  }
  return { inputErrors, changes };
}

/** POST /services/nav/config の本文。 */
export function buildNavConfigSaveBody(snapshot: NavConfigSnapshot, changes: readonly NavConfigChange[]): { base_sha256: string; changes: { node: string; name: string; value: number }[] } {
  return {
    base_sha256: snapshot.sha256,
    changes: changes.map(({ item, after }) => ({ node: item.node, name: item.shortName, value: after })),
  };
}

export type NavConfigSaveResult = {
  readonly backupName: string;
  readonly sha256: string;
  readonly diff: string;
  readonly changes: readonly { readonly node: string; readonly name: string; readonly before: number | null; readonly after: number }[];
};

/** 保存の応答を検査して取り込む。形が違えば null。 */
export function parseNavConfigSaveResult(body: unknown): NavConfigSaveResult | null {
  if (!isRecord(body) || body["ok"] !== true || typeof body["backup"] !== "string" || typeof body["sha256"] !== "string" || typeof body["diff"] !== "string" || !Array.isArray(body["changes"])) {
    return null;
  }
  const changes: NavConfigSaveResult["changes"][number][] = [];
  for (const entry of body["changes"] as unknown[]) {
    if (!isRecord(entry) || typeof entry["node"] !== "string" || typeof entry["name"] !== "string" || typeof entry["after"] !== "number") {
      return null;
    }
    const before = entry["before"];
    changes.push({ node: entry["node"], name: entry["name"], before: typeof before === "number" ? before : null, after: entry["after"] });
  }
  return { backupName: body["backup"], sha256: body["sha256"], diff: body["diff"], changes };
}

export function navConfigFileValueText(item: TuningItem, snapshot: NavConfigSnapshot | undefined): string {
  if (snapshot === undefined) {
    return "設定ファイルの値: 読めていません";
  }
  if (snapshot.unreadableNames.has(item.parameterName)) {
    return "設定ファイルの値: 数ではない書き方です（画面からは変えられません）";
  }
  const value = snapshot.values.get(item.parameterName);
  return value === undefined ? "設定ファイルの値: 書かれていません（ノードの既定値で動きます）" : `設定ファイルの値: ${formatTuningValue(item, value)}`;
}

export function navConfigInputText(item: TuningItem, snapshot: NavConfigSnapshot): string {
  const value = snapshot.values.get(item.parameterName);
  return value === undefined ? "" : formatTuningInputText(item, value);
}

/** 確認の画面の 1 行（変更前 → 変更後）。 */
export function navConfigChangeLine({ item, before, after }: NavConfigChange): string {
  const beforeText = before === null ? "（書かれていない）" : formatTuningValue(item, before);
  return `${item.label}: ${beforeText} → ${formatTuningValue(item, after)}`;
}

export const navConfigBaseWarnings: readonly string[] = [
  "robot.yaml を書き換えます。書く前に、元のファイルを robot.yaml.bak-<日時>-viewer として同じ場所に写します。",
  "動いているロボットには、まだ反映されません。nav を起動し直したとき（起動し直すとロボットは止まります）に、設定ファイルの値になります。",
  "lightweight-nav-stack の deploy.sh は、ロボットの robot.yaml がリポジトリの docker/config/robot.yaml と違うと止まります。ずっと使う値は、リポジトリの docker/config/robot.yaml にも PR で入れてください。",
];

/** 保存の確認の画面の注意。安全側にしか変えられない値を小さくするのは、ここが唯一の歯止め。 */
export function navConfigWarnings(changes: readonly NavConfigChange[]): string[] {
  const warnings = [...navConfigBaseWarnings];
  for (const { item, before, after } of changes) {
    if (before === null) {
      warnings.push(`${item.label}: 設定ファイルにまだ無い項目を足します。ノードの既定値から変わることがあります。`);
    }
    if (item.optionalReadGroup?.startsWith("local-plan") === true) {
      warnings.push(`${item.label}: lightnav の PR #118（局所経路）より前の版のロボットでは、書いても効きません。`);
    }
    if (item.isCappedBySafetyGate === true) {
      warnings.push(`${item.label}: 実際の指令は safety_gate の上限で頭打ちになります（ここで上げても、それ以上は出ません）。`);
    }
    const risky = item.riskyChange;
    if (before !== null && risky !== undefined && (risky.direction === "increase" ? after > before : after < before)) {
      warnings.push(`${item.label}: ${risky.warning}`);
    }
    if (before !== null && item.direction === "increase-only" && after < before) {
      warnings.push(`${item.label}: 実行時には小さくできない値（安全に関わる値）を、設定ファイルで小さくします。`);
    }
  }
  return warnings;
}

export const restartConfirmationWarnings: readonly string[] = [
  "nav を起動し直すと、ロボットは止まります。実行中の mission は切れます。",
  "起動し直している間は、自動走行の指令が出ません。ロボットが動いていないことを確かめてから押してください。",
  "起動し直したあとの値は、設定ファイルの値になります（画面で実行時に変えた値は、設定ファイルと同じでなければ消えます）。",
];

export type NavConfigApplyConditionInput = {
  readonly isWriteEnabled: boolean;
  readonly hasWritingConnection: boolean;
  readonly isBusy: boolean;
  readonly snapshot: NavConfigSnapshot | undefined;
  readonly request: NavConfigChangeRequest;
};

/** 「設定ファイルに保存」を押せない理由。押せるなら null。 */
export function navConfigSaveBlockedReason(input: NavConfigApplyConditionInput): string | null {
  if (!input.hasWritingConnection) {
    return "閲覧先を変えているので、この画面は使えません";
  }
  if (!input.isWriteEnabled) {
    return "書き込みのスイッチが無効です";
  }
  if (input.snapshot === undefined) {
    return "設定ファイルを読めていません";
  }
  if (!input.snapshot.isWritable) {
    return "設定ファイルが読み取り専用でマウントされています（service-manager の compose.yaml を確認してください）";
  }
  if (input.isBusy) {
    return "前の操作の返事を待っています";
  }
  if (input.request.inputErrors.size > 0) {
    return "入力に問題があります";
  }
  if (input.request.changes.length === 0) {
    return "入力が設定ファイルの値と同じです";
  }
  return null;
}

/** 「nav を起動し直す」を押せない理由。押せるなら null。 */
export function navRestartBlockedReason(input: { isWriteEnabled: boolean; hasWritingConnection: boolean; isBusy: boolean }): string | null {
  if (!input.hasWritingConnection) {
    return "閲覧先を変えているので、この画面は使えません";
  }
  if (!input.isWriteEnabled) {
    return "書き込みのスイッチが無効です";
  }
  if (input.isBusy) {
    return "前の操作の返事を待っています";
  }
  return null;
}
