import { staleThresholdMs } from "../config.ts";
import type { Parameter } from "../connection/protocol.ts";

export type TuningNode = "obstacle_monitor" | "controller_node" | "lightnav_mission";

/**
 * 実行時に変えられる方向。基準はノードが起動したときの値で、ビューアからは読めない。
 * - increase-only: 起動時の値以上にだけ変えられる（安全側）。
 * - both: どちらにも変えられる。
 * - read-only: 実行時には変えられない。表示だけ。
 */
export type TuningDirection = "increase-only" | "both" | "read-only";

export type TuningItem = {
  readonly node: TuningNode;
  readonly shortName: string;
  /** ブリッジでの名前（`/<ノード>.<名前>`）。 */
  readonly parameterName: string;
  readonly label: string;
  readonly unit: string;
  /** 短い説明（日本語）。 */
  readonly description: string;
  readonly valueType: "double" | "integer";
  readonly direction: TuningDirection;
  /** 画面で確かめる範囲（防護ではない。無駄な要求と打ち間違いを防ぐため）。本当の制限はロボット側。 */
  readonly minimum: number;
  readonly maximum: number;
  /** true なら 0 も選べる（false なら 0 は範囲の外）。 */
  readonly isZeroAllowed: boolean;
  readonly step: number;
  readonly fractionDigits: number;
  /** true なら、ロボットの版によっては無い名前（読めなければ「この版には無い」と出す）。 */
  readonly isOptionalOnRobot: boolean;
  /** true なら、controller の出力は safety_gate の上限（ceiling）で頭打ちになる。画面の上限は、その上限に合わせる。 */
  readonly isCappedBySafetyGate?: boolean;
  /** 値がこの方向に変わるとき、確認の画面に出す注意。 */
  readonly riskyChange?: { readonly direction: "increase" | "decrease"; readonly warning: string };
};

export const tuningNodeLabels: Record<TuningNode, string> = {
  obstacle_monitor: "障害物の判定（obstacle_monitor）",
  controller_node: "避けるときの動き（controller_node）",
  lightnav_mission: "waypoint の到達（lightnav_mission）",
};

export const tuningNodes: readonly TuningNode[] = ["obstacle_monitor", "controller_node", "lightnav_mission"];

type TuningItemSource = Omit<TuningItem, "parameterName" | "isOptionalOnRobot" | "isZeroAllowed" | "valueType" | "riskyChange" | "isCappedBySafetyGate"> &
  Partial<Pick<TuningItem, "isOptionalOnRobot" | "isZeroAllowed" | "valueType" | "riskyChange" | "isCappedBySafetyGate">>;

function defineItem(source: TuningItemSource): TuningItem {
  return {
    valueType: "double",
    isOptionalOnRobot: false,
    isZeroAllowed: false,
    ...source,
    parameterName: `/${source.node}.${source.shortName}`,
  };
}

const smallerIsLessSafe = (warning: string): NonNullable<TuningItem["riskyChange"]> => ({ direction: "decrease", warning });

/**
 * 項目の表。名前・方向は lightweight-nav-stack（develop）の各 README と、ノードの検証のコードに合わせる。
 * 既定値・起動時の値は書かない（ロボット側の設定ファイルが持つ）。
 */
export const tuningItems: readonly TuningItem[] = [
  defineItem({
    node: "obstacle_monitor",
    shortName: "inflation_radius_m",
    label: "障害物を膨らませる幅",
    unit: "m",
    description: "障害物の周りに足す余白です。大きいほど、障害物から離れて避けます。",
    direction: "increase-only",
    minimum: 0,
    maximum: 5,
    isZeroAllowed: true,
    step: 0.05,
    fractionDigits: 2,
    riskyChange: smallerIsLessSafe("膨らませる幅が小さくなります。障害物に近づきやすくなります。"),
  }),
  defineItem({
    node: "obstacle_monitor",
    shortName: "blind_radius_m",
    label: "死角の半径",
    unit: "m",
    description: "センサーの周りで、空きと判断して障害物の記憶を消さない半径です。",
    direction: "increase-only",
    minimum: 0,
    maximum: 5,
    isZeroAllowed: true,
    step: 0.05,
    fractionDigits: 2,
    riskyChange: smallerIsLessSafe("死角の半径が小さくなります。近くの障害物の記憶を消しやすくなります。"),
  }),
  defineItem({
    node: "obstacle_monitor",
    shortName: "memory_max_age_s",
    label: "観測中のセルの記憶を整理する時間",
    unit: "s",
    description: "観測中のセルに残った古いキーを整理するまでの時間です。",
    direction: "increase-only",
    minimum: 0,
    maximum: 600,
    step: 1,
    fractionDigits: 1,
    riskyChange: smallerIsLessSafe("記憶を整理するまでの時間が短くなります。障害物の記憶を早く手放します。"),
  }),
  defineItem({
    node: "obstacle_monitor",
    shortName: "memory_unobserved_max_age_s",
    label: "死角にある障害物を忘れるまでの時間",
    unit: "s",
    description: "死角や測線のないセルを、最後に見えてから消すまでの時間です。lightnav の新しい版にだけあります。",
    direction: "increase-only",
    minimum: 0,
    maximum: 600,
    step: 1,
    fractionDigits: 1,
    isOptionalOnRobot: true,
    riskyChange: smallerIsLessSafe("死角の障害物を早く忘れます。"),
  }),
  defineItem({
    node: "obstacle_monitor",
    shortName: "memory_max_range_m",
    label: "記憶を保つ最大の距離",
    unit: "m",
    description: "車体からこの距離を超えた障害物の記憶は消します。実行時には変えられません（表示だけ）。",
    direction: "read-only",
    minimum: 0,
    maximum: 100,
    step: 0.1,
    fractionDigits: 2,
  }),
  defineItem({
    node: "controller_node",
    shortName: "arc_length_m",
    label: "避ける線の長さ",
    unit: "m",
    description: "避けるために引く円弧の長さです。長いほど、遠くの障害物まで見て避けます。",
    direction: "increase-only",
    minimum: 0,
    maximum: 10,
    step: 0.1,
    fractionDigits: 2,
    riskyChange: smallerIsLessSafe("避ける線が短くなります。遠くの障害物を見ずに避けます。"),
  }),
  defineItem({
    node: "controller_node",
    shortName: "arc_candidate_count",
    label: "避ける線の本数",
    unit: "本",
    description: "避ける線の候補の数です。多いほど細かく選べます。",
    valueType: "integer",
    direction: "both",
    minimum: 1,
    maximum: 99,
    step: 1,
    fractionDigits: 0,
  }),
  defineItem({
    node: "controller_node",
    shortName: "v_avoid",
    label: "避けているときの速さ",
    unit: "m/s",
    description: "避けているときの直進の速さです。線の曲がり方の限界は、旋回の最大 ÷ この速さで決まります。実際の指令は safety_gate の上限で頭打ちになります。",
    direction: "both",
    isCappedBySafetyGate: true,
    minimum: 0,
    maximum: 0.8,
    step: 0.05,
    fractionDigits: 2,
    riskyChange: { direction: "increase", warning: "避けているときの速さが上がります。" },
  }),
  defineItem({
    node: "controller_node",
    shortName: "w_max",
    label: "旋回の最大の速さ",
    unit: "rad/s",
    description: "自動走行の旋回の最大です。避ける線の最大の曲がり（旋回の最大 ÷ 避けている速さ）と、経路をたどるときの旋回に効きます。実際の指令は safety_gate の上限で頭打ちになります。",
    direction: "both",
    isCappedBySafetyGate: true,
    minimum: 0,
    maximum: 0.6,
    step: 0.05,
    fractionDigits: 2,
    riskyChange: { direction: "increase", warning: "旋回が速くなります。" },
  }),
  defineItem({
    node: "lightnav_mission",
    shortName: "default_arrival_radius_m",
    label: "waypoint の到達半径（途中の点）",
    unit: "m",
    description: "この距離に入ったら、次の waypoint に進みます。waypoint ごとに半径が決まっていれば、そちらが優先されます。",
    direction: "both",
    minimum: 0,
    maximum: 10,
    step: 0.1,
    fractionDigits: 2,
  }),
  defineItem({
    node: "lightnav_mission",
    shortName: "final_arrival_radius_m",
    label: "waypoint の到達半径（最後の点）",
    unit: "m",
    description: "最後の waypoint に着いたとみなす距離です。waypoint ごとに半径が決まっていれば、そちらが優先されます。",
    direction: "both",
    minimum: 0,
    maximum: 10,
    step: 0.1,
    fractionDigits: 2,
  }),
];

export function itemsOfNode(node: TuningNode): TuningItem[] {
  return tuningItems.filter((item) => item.node === node);
}

/** 読み戻した値（名前 → 値と読めた時刻）。 */
export type TuningReading = { readonly value: number; readonly readAtMs: number };
export type TuningReadings = ReadonlyMap<string, TuningReading>;

function isReadableNumber(item: TuningItem, value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return false;
  }
  return item.valueType === "double" || Number.isInteger(value);
}

/** 返事から、頼んだ項目の値を取り出す。数で読めない値・知らない名前は無視する（全部そろわなくてよい）。 */
export function parseTuningValues(parameters: readonly Parameter[]): Map<string, number> {
  const values = new Map<string, number>();
  for (const item of tuningItems) {
    const value = parameters.find((parameter) => parameter.name === item.parameterName)?.value;
    if (isReadableNumber(item, value)) {
      values.set(item.parameterName, value);
    }
  }
  return values;
}

/**
 * 読み直しで頼む名前の組。ノードごとに別の要求にし、1 つのノードが応答しなくても、ほかのノードの値は使えるようにする。
 * ロボットの版によっては無い名前は、さらに 1 つずつ別に頼む
 * （名前が 1 つでも無いと、そのノードの返事が空になるおそれがあるため。ほかの名前の値を巻き込まない）。
 */
export function tuningReadRequests(): string[][] {
  const ordinaryRequests = tuningNodes
    .map((node) => itemsOfNode(node).filter((item) => !item.isOptionalOnRobot).map((item) => item.parameterName))
    .filter((names) => names.length > 0);
  const optionalRequests = tuningItems.filter((item) => item.isOptionalOnRobot).map((item) => [item.parameterName]);
  return [...ordinaryRequests, ...optionalRequests];
}

/** 最後に読めてから staleThresholdMs.status を超えたら古い。一度も読めていなければ古い。 */
export function isTuningReadingStale(reading: TuningReading | undefined, nowMs: number): boolean {
  return reading === undefined || nowMs - reading.readAtMs > staleThresholdMs.status;
}

/** 浮動小数点の誤差を、表示の桁数に丸めて取り除く。 */
export function roundToItemDigits(item: TuningItem, value: number): number {
  return Number(value.toFixed(item.fractionDigits));
}

export function formatTuningValue(item: TuningItem, value: number): string {
  return `${value.toFixed(item.fractionDigits)} ${item.unit}`;
}

/** 入力欄に入れる文字（単位なし）。 */
export function formatTuningInputText(item: TuningItem, value: number): string {
  return value.toFixed(item.fractionDigits);
}

/** 方向の制約の文。 */
export function constraintText(item: TuningItem): string {
  switch (item.direction) {
    case "increase-only":
      return "大きくする方向だけ（起動時の値以上）。起動時の値より小さくすると、ロボットが拒みます。起動時の値は読めません。";
    case "both":
      return "大きくも小さくもできます。";
    case "read-only":
      return "実行時には変えられません（表示だけ）。";
  }
}

export function isWithinTuningRange(item: TuningItem, value: number): boolean {
  if (!Number.isFinite(value) || value > item.maximum || value < item.minimum) {
    return false;
  }
  if (value === 0 && !item.isZeroAllowed) {
    return false;
  }
  if (item.valueType === "integer" && !Number.isInteger(value)) {
    return false;
  }
  return true;
}

function rangeText(item: TuningItem): string {
  const maximumText = formatTuningValue(item, item.maximum);
  if (item.isZeroAllowed) {
    return `${formatTuningValue(item, item.minimum)} から ${maximumText} まで`;
  }
  if (item.minimum === 0) {
    return `0 より大きく ${maximumText} まで`;
  }
  return `${formatTuningValue(item, item.minimum)} から ${maximumText} まで`;
}

/** 入力の文字を数にする。空・数でない文字は undefined。 */
export function parseTuningInput(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") {
    return undefined;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** 入力の検査。問題が無ければ null、あれば短い理由。 */
export function validateTuningInput(item: TuningItem, text: string): string | null {
  const value = parseTuningInput(text);
  if (value === undefined) {
    return "数を入れてください";
  }
  if (item.valueType === "integer" && !Number.isInteger(value)) {
    return "整数を入れてください";
  }
  if (!isWithinTuningRange(item, roundToItemDigits(item, value))) {
    return `範囲の外です（${rangeText(item)}）`;
  }
  return null;
}

export type TuningChange = {
  readonly item: TuningItem;
  readonly before: number;
  readonly after: number;
};

export type TuningChangeRequest = {
  /** 項目ごとの入力の問題（名前 → 理由）。 */
  readonly inputErrors: ReadonlyMap<string, string>;
  /** 今の値から変わる項目。今の値が読めていない項目・表示だけの項目は入らない。 */
  readonly changes: readonly TuningChange[];
};

/** 入力の文字（触った項目だけ）と今の値から、変わる項目を作る。今の値と同じ項目は入らない。 */
export function buildTuningChangeRequest(
  inputTexts: ReadonlyMap<string, string>,
  currentValues: ReadonlyMap<string, number>,
): TuningChangeRequest {
  const inputErrors = new Map<string, string>();
  const changes: TuningChange[] = [];
  for (const item of tuningItems) {
    const text = inputTexts.get(item.parameterName);
    const before = currentValues.get(item.parameterName);
    if (text === undefined || before === undefined || item.direction === "read-only") {
      continue;
    }
    const errorText = validateTuningInput(item, text);
    if (errorText !== null) {
      inputErrors.set(item.parameterName, errorText);
      continue;
    }
    const after = roundToItemDigits(item, parseTuningInput(text) ?? before);
    // 表示の桁数で比べる（ロボットの値の桁が多くても、丸めた表示のままなら、変更として送らない）。
    if (after !== roundToItemDigits(item, before)) {
      changes.push({ item, before, after });
    }
  }
  return { inputErrors, changes };
}

/**
 * 送る内容。どの小数にも type: "float64" を付ける（付けないと、1.0 が JSON で 1 になり、
 * ブリッジが整数として渡して、ノードが型の違いで拒む）。整数の項目には付けない（付けると小数として渡る）。
 */
export function buildTuningParameters(changes: readonly TuningChange[]): Parameter[] {
  return changes.map(({ item, after }) =>
    item.valueType === "double" ? { name: item.parameterName, value: after, type: "float64" } : { name: item.parameterName, value: after },
  );
}

export type TuningJudgement = "accepted" | "rejected";

/** 返ってきた値が頼んだ値と同じなら受け付けられた。名前が無い・値が無い・違う値は受け付けられていない。 */
export function judgeTuningResponse(changes: readonly TuningChange[], response: readonly Parameter[]): Map<string, TuningJudgement> {
  const judgements = new Map<string, TuningJudgement>();
  for (const { item, after } of changes) {
    const returned = response.find((parameter) => parameter.name === item.parameterName)?.value;
    judgements.set(item.parameterName, returned === after ? "accepted" : "rejected");
  }
  return judgements;
}

/** 確認の画面の注意。実行時の変更は再起動で戻ること、危ない方向の変更、起動時の値より小さいときの拒否。 */
export function confirmationWarnings(changes: readonly TuningChange[]): string[] {
  const warnings = ["走行中でもすぐに反映されます。", "ロボット側を起動し直すと、設定ファイルの値に戻ります（ここでの変更は保存されません）。"];
  for (const { item } of changes) {
    if (item.isCappedBySafetyGate === true) {
      warnings.push(`${item.label}: 実際の指令は safety_gate の上限で頭打ちになります（ここで上げても、それ以上は出ません）。`);
    }
  }
  for (const { item, before, after } of changes) {
    const risky = item.riskyChange;
    if (risky !== undefined && (risky.direction === "increase" ? after > before : after < before)) {
      warnings.push(`${item.label}: ${risky.warning}`);
    }
  }
  if (changes.some(({ item, before, after }) => item.direction === "increase-only" && after < before)) {
    warnings.push("今より小さくする項目があります。起動時の値より小さいと、ロボットが受け付けません。");
  }
  return warnings;
}

/** 確認の画面の 1 行。 */
export function changeLine({ item, before, after }: TuningChange): string {
  return `${item.label}: ${formatTuningValue(item, before)} → ${formatTuningValue(item, after)}`;
}

/** 拒まれたときの補足。ノードが返した理由（reason）は、ブリッジが捨てるのでビューアには届かない。 */
export function rejectionHint(item: TuningItem): string {
  const constraint = item.direction === "increase-only" ? "起動時の値より小さい値は受け付けられません。" : "";
  return `${constraint}理由はロボット側のログにあります。`;
}

export type TuningApplyConditionInput = {
  readonly isWriteEnabled: boolean;
  readonly hasWritingConnection: boolean;
  readonly isWritingConnected: boolean;
  readonly isParametersAdvertised: boolean;
  readonly isWaitingForResponse: boolean;
  readonly request: TuningChangeRequest;
  /** 変える項目の今の値のうち、古いものがあるか。 */
  readonly hasStaleTarget: boolean;
};

/** 「適用」を押せない理由。押せるなら null。 */
export function tuningApplyBlockedReason(input: TuningApplyConditionInput): string | null {
  if (!input.hasWritingConnection) {
    return "閲覧先を変えているので、書き込み用の接続がありません。この画面は使えません";
  }
  if (!input.isWriteEnabled) {
    return "書き込みのスイッチが無効です";
  }
  if (!input.isWritingConnected) {
    return "書き込み用の接続が切れています";
  }
  if (!input.isParametersAdvertised) {
    return "ブリッジがパラメータの機能を申し出ていません";
  }
  if (input.isWaitingForResponse) {
    return "前の適用の返事を待っています";
  }
  if (input.request.inputErrors.size > 0) {
    return "入力に問題があります";
  }
  if (input.request.changes.length === 0) {
    return "入力が今の値と同じです";
  }
  if (input.hasStaleTarget) {
    return "今の値が古い項目があるので、適用できません";
  }
  return null;
}
