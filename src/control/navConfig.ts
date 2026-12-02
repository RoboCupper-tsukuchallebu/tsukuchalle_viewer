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
 * lightnav の設定の保存（Issue #27）。書き込み先は robot.local.yaml（robot.yaml は書かない。lightnav が robot.yaml のあとに重ねて読む）。
 * 保存できる項目は、実行時に変えられる項目（表示だけの項目を除く）と同じ。service-manager の許可リスト
 * （service-manager/nav_config_items.json）と一致させる（test/navConfig.test.ts が突き合わせる）。
 * 範囲・順序の制約を最後に守るのは service-manager で、ここの検査は防護ではない。
 */
export const savableItems: readonly TuningItem[] = tuningItems.filter((item) => item.direction !== "read-only");

/** 値の出どころのファイル。 */
export type NavConfigSource = "robot.yaml" | "robot.local.yaml";

export type NavConfigSnapshot = {
  /** 読んだファイル（robot.yaml と robot.local.yaml）の sha256。保存はこの値を添え、違えば（読んだあとに変わっていれば）service-manager が断る。 */
  readonly sha256: string;
  /** 効いている値（robot.local.yaml が robot.yaml に重なった値。ブリッジでの名前 → 値）。どちらにも無い項目は入らない。 */
  readonly values: ReadonlyMap<string, number>;
  /** 値の出どころ（ブリッジでの名前 → ファイル）。値が入らない項目は入らない。 */
  readonly sources: ReadonlyMap<string, NavConfigSource>;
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
  const sources = new Map<string, NavConfigSource>();
  const sourceRecords = isRecord(body["sources"]) ? body["sources"] : {};
  for (const [node, nodeValues] of Object.entries(body["values"])) {
    if (!isRecord(nodeValues)) {
      return null;
    }
    const nodeSources = sourceRecords[node];
    for (const [name, value] of Object.entries(nodeValues)) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        continue;
      }
      const source = isRecord(nodeSources) ? nodeSources[name] : undefined;
      if (source !== "robot.yaml" && source !== "robot.local.yaml") {
        return null;
      }
      values.set(parameterNameOf(node, name), value);
      sources.set(parameterNameOf(node, name), source);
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
  return { sha256: body["sha256"], values, sources, unreadableNames, isWritable: body["writable"] === true };
}

export type NavConfigChange = {
  readonly item: TuningItem;
  /** 今効いている値（robot.local.yaml が robot.yaml に重なった値）。どちらにも無ければ null（ノードの既定値で動いている）。 */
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
  /** 書く前に写した robot.local.yaml の名前。robot.local.yaml を作ったときは写すものが無いので null。 */
  readonly backupName: string | null;
  readonly isCreated: boolean;
  readonly sha256: string;
  readonly diff: string;
  readonly changes: readonly { readonly node: string; readonly name: string; readonly before: number | null; readonly after: number }[];
};

/** 保存の応答を検査して取り込む。形が違えば null。 */
export function parseNavConfigSaveResult(body: unknown): NavConfigSaveResult | null {
  const backup = isRecord(body) ? body["backup"] : undefined;
  if (!isRecord(body) || body["ok"] !== true || (typeof backup !== "string" && backup !== null) || typeof body["sha256"] !== "string" || typeof body["diff"] !== "string" || !Array.isArray(body["changes"])) {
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
  return { backupName: backup, isCreated: body["is_created"] === true, sha256: body["sha256"], diff: body["diff"], changes };
}

export function navConfigFileValueText(item: TuningItem, snapshot: NavConfigSnapshot | undefined): string {
  if (snapshot === undefined) {
    return "設定ファイルの値: 読めていません";
  }
  if (snapshot.unreadableNames.has(item.parameterName)) {
    return "設定ファイルの値: 数ではない書き方です（画面からは変えられません）";
  }
  const value = snapshot.values.get(item.parameterName);
  if (value === undefined) {
    return "設定ファイルの値: 書かれていません（ノードの既定値で動きます）";
  }
  const source = snapshot.sources.get(item.parameterName);
  const sourceText = source === "robot.local.yaml" ? "robot.local.yaml で上書き" : "robot.yaml";
  return `設定ファイルの値: ${formatTuningValue(item, value)}（${sourceText}）`;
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
  "robot.local.yaml に書きます（robot.yaml は書きません）。robot.local.yaml があれば、書く前に robot.local.yaml.bak-<日時>-viewer として同じ場所に写します（新しい 20 個を残します）。",
  "lightnav が robot.local.yaml を robot.yaml のあとに重ねて読む版でだけ、値が効きます。その版より前では、書いても何も変わりません。",
  "動いているロボットには、まだ反映されません。nav を起動し直したとき（起動し直すとロボットは止まります）に、反映されます。",
];

/** 保存の確認の画面の注意。安全側にしか変えられない値を小さくするのは、ここが唯一の歯止め。 */
export function navConfigWarnings(changes: readonly NavConfigChange[]): string[] {
  const warnings = [...navConfigBaseWarnings];
  for (const { item, before, after } of changes) {
    if (before === null) {
      warnings.push(`${item.label}: 設定ファイルにまだ無い項目を足します。ノードの既定値から変わることがあります。`);
    }
    if (item.versionNote !== undefined) {
      warnings.push(`${item.label}: ${item.versionNote}`);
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
    if (item.direction === "increase-only" && after === 0) {
      warnings.push(`${item.label}: 0 にします。この判定の余裕（範囲）がなくなります。`);
    }
  }
  return warnings;
}

export const restartConfirmationWarnings: readonly string[] = [
  "nav を起動し直すと、ロボットは止まります。実行中の mission は切れます。",
  "mission の goal が終わっていない（走行中・計画中・一時停止中）ときは、起動し直しを断られます。先に停止してください。確かめられないときも断られます。",
  "起動し直す前に safety_gate を deactivate します。起動し直しのあと、ノードがすべて active になったかを確かめて、結果を出します。",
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
    return "config ディレクトリが読み取り専用でマウントされています（service-manager の compose.yaml を確認してください）";
  }
  if (input.isBusy) {
    return "前の操作の返事を待っています";
  }
  if (input.request.inputErrors.size > 0) {
    return "入力に問題があります";
  }
  if (input.request.changes.length === 0) {
    return "入力が今効いている値と同じです";
  }
  return null;
}

/** mission の feedback の状態のうち、起動し直しを断るもの（走行中・計画中・一時停止中）。 */
export const missionStatesBlockingRestart: readonly string[] = ["FOLLOWING", "PLANNING", "PAUSED"];

/**
 * feedback の状態が新しいうえで、走行中・計画中・一時停止中なら、その理由。そうでなければ null。
 * feedback は走行中だけ出る。古い（出なくなった）状態は、終わった mission の最後の値なので、断る理由にしない。
 * 受け取っていないときも null（service-manager が goal の状態を見て断る）。
 */
export function missionRestartBlockedReason(state: unknown, ageMs: number | undefined, staleThresholdMs: number): string | null {
  if (typeof state !== "string" || ageMs === undefined || ageMs > staleThresholdMs || !missionStatesBlockingRestart.includes(state)) {
    return null;
  }
  return state === "PAUSED" ? "mission が一時停止中です。止めてから押してください" : `mission が走行中です（${state}）。止めてから押してください`;
}

/** 「nav を起動し直す」を押せない理由。押せるなら null。 */
export function navRestartBlockedReason(input: { isWriteEnabled: boolean; hasWritingConnection: boolean; isBusy: boolean; missionReason?: string | null }): string | null {
  if (!input.hasWritingConnection) {
    return "閲覧先を変えているので、この画面は使えません";
  }
  if (!input.isWriteEnabled) {
    return "書き込みのスイッチが無効です";
  }
  if (input.isBusy) {
    return "前の操作の返事を待っています";
  }
  return input.missionReason ?? null;
}
