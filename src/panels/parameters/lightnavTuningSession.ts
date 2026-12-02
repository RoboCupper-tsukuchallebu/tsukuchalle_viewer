import { lightnavTuningPollIntervalMs, lightnavTuningReadTimeoutMs, lightnavTuningSetTimeoutMs } from "../../config.ts";
import { ParameterRequestTimeoutError, type FoxgloveClient } from "../../connection/foxgloveClient.ts";
import type { Parameter } from "../../connection/protocol.ts";
import {
  buildTuningParameters,
  changeLine,
  formatTuningValue,
  judgeTuningResponse,
  parseTuningValues,
  rejectionHint,
  tuningReadRequests,
  type TuningChange,
  type TuningReadings,
} from "../../control/lightnavTuning.ts";

export type TuningApplyOutcome = {
  /** 項目ごとの結果の文。 */
  readonly messages: readonly string[];
  readonly isError: boolean;
  /** ロボットが受け付けた項目の名前。入力を捨ててよいのは、これだけ。 */
  readonly acceptedParameterNames: readonly string[];
};

/**
 * lightnav の走行の調整項目の、読み直しと書き込み。画面（DOM）は知らない。
 * 書き込み用の接続を使う。接続が無い（閲覧先を変えている）ときは client が null。
 * 読み直しは、全部の値がそろわなくてもよい（止まっているノードがあっても、ほかの値は出す）。
 */
export class LightnavTuningSession {
  readings: TuningReadings = new Map();
  isWaitingForResponse = false;

  readonly #client: FoxgloveClient | null;
  readonly #onChange: () => void;
  readonly #unsubscribers: (() => void)[] = [];
  /** 返事を待っている読み直しの要求（名前の組）。 */
  readonly #readingRequestKeys = new Set<string>();
  /** 適用の開始と終了で増える。この間に始まった読み直しの結果は捨てる（古い値で上書きしない）。 */
  #writeGeneration = 0;
  #pollTimer: ReturnType<typeof setInterval> | undefined;
  #isDisposed = false;

  constructor(client: FoxgloveClient | null, onChange: () => void) {
    this.#client = client;
    this.#onChange = onChange;
  }

  get isConnected(): boolean {
    return this.#client?.state === "connected";
  }

  get isParametersAdvertised(): boolean {
    return this.#client?.hasCapability("parameters") ?? false;
  }

  start(): void {
    if (this.#client !== null) {
      this.#unsubscribers.push(this.#client.on("stateChanged", this.#handleStateChanged), this.#client.on("serverInfo", this.#handleServerInfo));
    }
    this.#pollTimer = setInterval(() => {
      void this.readNow();
      this.#onChange(); // 古さの表示を更新する
    }, lightnavTuningPollIntervalMs);
    void this.readNow();
  }

  dispose(): void {
    this.#isDisposed = true;
    clearInterval(this.#pollTimer);
    this.#unsubscribers.forEach((unsubscribe) => {
      unsubscribe();
    });
    this.#unsubscribers.length = 0;
  }

  /**
   * 要求ごとに（ノードごとに）読み直す。前の返事が来るまでは、同じ要求を送らない（止まっているノードがあっても、
   * ほかのノードの読み直しは続く）。適用の返事を待っている間は、どれも送らない。
   */
  async readNow(): Promise<void> {
    const client = this.#client;
    if (client === null || this.isWaitingForResponse || !this.#isActive() || !this.isConnected || !this.isParametersAdvertised) {
      return;
    }
    await Promise.allSettled(tuningReadRequests().map((names) => this.#readOnce(client, names)));
  }

  async #readOnce(client: FoxgloveClient, names: string[]): Promise<void> {
    const requestKey = names.join(",");
    if (this.#readingRequestKeys.has(requestKey)) {
      return;
    }
    this.#readingRequestKeys.add(requestKey);
    const generationAtStart = this.#writeGeneration;
    try {
      const parameters = await client.getParameters(names, lightnavTuningReadTimeoutMs);
      if (this.#isActive() && generationAtStart === this.#writeGeneration) {
        this.#mergeValues(parseTuningValues(parameters));
      }
    } catch {
      // 読めなかった。その要求の項目の時刻はそのままにして、古くなるのを待つ。
    } finally {
      this.#readingRequestKeys.delete(requestKey);
      if (this.#isActive()) {
        this.#onChange();
      }
    }
  }

  /** setParameters を 1 回だけ送り、項目ごとの結果を文にする。 */
  async apply(changes: readonly TuningChange[]): Promise<TuningApplyOutcome> {
    const client = this.#client;
    if (client === null || this.isWaitingForResponse) {
      return { messages: ["送れませんでした"], isError: true, acceptedParameterNames: [] };
    }
    this.isWaitingForResponse = true;
    this.#writeGeneration += 1;
    this.#onChange();
    try {
      const response = await client.setParameters(buildTuningParameters(changes), lightnavTuningSetTimeoutMs);
      return this.#interpretResponse(changes, response);
    } catch (error) {
      return this.#interpretFailure(error);
    } finally {
      this.isWaitingForResponse = false;
      this.#writeGeneration += 1;
      if (this.#isActive()) {
        this.#onChange();
      }
    }
  }

  #interpretResponse(changes: readonly TuningChange[], response: readonly Parameter[]): TuningApplyOutcome {
    const judgements = judgeTuningResponse(changes, response);
    const returnedValues = parseTuningValues(response);
    this.#mergeValues(returnedValues);
    // 頼んだ名前の値がそろわなかったとき（空の返事など）は、知らない値を新しいと見せず、すぐ読み直す。
    if (changes.some(({ item }) => !returnedValues.has(item.parameterName))) {
      queueMicrotask(() => {
        void this.readNow();
      });
    }
    const messages: string[] = [];
    const acceptedParameterNames: string[] = [];
    for (const change of changes) {
      if (judgements.get(change.item.parameterName) === "accepted") {
        acceptedParameterNames.push(change.item.parameterName);
        messages.push(`${changeLine(change)}: 変えました`);
        continue;
      }
      const currentValue = this.readings.get(change.item.parameterName)?.value;
      const currentText = currentValue === undefined ? "" : `（今の値: ${formatTuningValue(change.item, currentValue)}）`;
      messages.push(`${change.item.label}: ロボットが受け付けませんでした${currentText}。${rejectionHint(change.item)}`);
    }
    return { messages, isError: acceptedParameterNames.length < changes.length, acceptedParameterNames };
  }

  /** 返ってきた値だけを、今の値として取り込む（返ってこなかった項目の時刻は更新しない）。 */
  #mergeValues(values: ReadonlyMap<string, number>): void {
    if (values.size === 0) {
      return;
    }
    const nowMs = Date.now();
    const merged = new Map(this.readings);
    for (const [name, value] of values) {
      merged.set(name, { value, readAtMs: nowMs });
    }
    this.readings = merged;
  }

  #interpretFailure(error: unknown): TuningApplyOutcome {
    if (error instanceof ParameterRequestTimeoutError) {
      queueMicrotask(() => {
        void this.readNow();
      });
      return {
        messages: ["応答がありません。ロボット側では反映された可能性があります。読み直した今の値を確認してください"],
        isError: true,
        acceptedParameterNames: [],
      };
    }
    if (error instanceof Error && error.message === "disconnected") {
      return { messages: ["接続が切れました。変わったかどうか分かりません"], isError: true, acceptedParameterNames: [] };
    }
    return { messages: ["送れませんでした"], isError: true, acceptedParameterNames: [] };
  }

  #isActive(): boolean {
    return !this.#isDisposed;
  }

  readonly #handleStateChanged = (): void => {
    this.#onChange();
    void this.readNow(); // つながり直したら、すぐ読み直す
  };

  readonly #handleServerInfo = (): void => {
    void this.readNow();
  };
}
