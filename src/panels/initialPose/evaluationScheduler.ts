import type { PoseCandidate, PoseEvaluation } from "../../control/evaluatePose.ts";

/** 候補が落ち着いたとみなすまで待つ時間と、busy のあとに評価し直すまでの時間（ミリ秒）。 */
export const evaluationTiming = { debounceMs: 300, busyRetryMs: 500 } as const;

const busyMessage = "busy";

export type EvaluationState =
  | { kind: "idle" }
  | { kind: "waiting"; candidate: PoseCandidate }
  | { kind: "evaluating"; candidate: PoseCandidate }
  | { kind: "result"; candidate: PoseCandidate; evaluation: PoseEvaluation }
  | { kind: "failed"; candidate: PoseCandidate; reason: string };

export type EvaluationScheduler = {
  readonly state: EvaluationState;
  /** undefined は候補なし（評価しない）。 */
  setCandidate(candidate: PoseCandidate | undefined): void;
  /** 同じ候補でも、すぐ評価し直す。 */
  reevaluate(): void;
  /** その候補の評価が出ていれば返す。 */
  resultFor(candidate: PoseCandidate): PoseEvaluation | undefined;
  dispose(): void;
};

function isSameCandidate(left: PoseCandidate | undefined, right: PoseCandidate | undefined): boolean {
  return left !== undefined && right !== undefined && left.x === right.x && left.y === right.y && left.yawRadians === right.yawRadians;
}

/**
 * 候補が変わるたびに待ち直し、落ち着いたら 1 回評価する。同時に送るのは 1 本だけにする（ノードは評価中の要求を busy で断る）。
 * 返ってきたときに候補が変わっていれば、古い結果は捨てて新しい候補で評価し直す。
 */
export function createEvaluationScheduler(options: {
  evaluate: (candidate: PoseCandidate) => Promise<PoseEvaluation>;
  onChange: (state: EvaluationState) => void;
}): EvaluationScheduler {
  let state: EvaluationState = { kind: "idle" };
  let candidate: PoseCandidate | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isInFlight = false;
  /** 評価中に「もう一度評価」が押された。終わったら評価し直す。 */
  let isRerunRequested = false;
  let isBusyRetried = false;
  let isDisposed = false;

  const setState = (next: EvaluationState) => {
    state = next;
    options.onChange(next);
  };
  const schedule = (delayMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, delayMs);
  };
  const run = async () => {
    const target = candidate;
    if (target === undefined) return;
    if (isInFlight) {
      isRerunRequested = true;
      return;
    }
    isInFlight = true;
    setState({ kind: "evaluating", candidate: target });
    let outcome: { evaluation: PoseEvaluation } | { reason: string };
    try {
      outcome = { evaluation: await options.evaluate(target) };
    } catch (error) {
      outcome = { reason: error instanceof Error ? error.message : String(error) };
    }
    isInFlight = false;
    if (isDisposed) return;
    const isRerunNeeded = isRerunRequested || !isSameCandidate(target, candidate);
    isRerunRequested = false;
    if (isRerunNeeded) {
      // 途中で候補が変わったか、評価し直しを頼まれた。待っている timer が無ければ、今の候補の評価を始める。
      if (candidate !== undefined && timer === undefined) schedule(0);
      return;
    }
    if ("reason" in outcome) {
      setState({ kind: "failed", candidate: target, reason: outcome.reason });
      return;
    }
    if (!outcome.evaluation.success && outcome.evaluation.message === busyMessage && !isBusyRetried) {
      isBusyRetried = true;
      setState({ kind: "waiting", candidate: target });
      schedule(evaluationTiming.busyRetryMs);
      return;
    }
    setState({ kind: "result", candidate: target, evaluation: outcome.evaluation });
  };

  return {
    get state() {
      return state;
    },
    setCandidate(next) {
      if (isDisposed || isSameCandidate(next, candidate)) return;
      candidate = next;
      isBusyRetried = false;
      if (next === undefined) {
        clearTimeout(timer);
        timer = undefined;
        setState({ kind: "idle" });
        return;
      }
      setState({ kind: "waiting", candidate: next });
      schedule(evaluationTiming.debounceMs);
    },
    reevaluate() {
      if (isDisposed || candidate === undefined) return;
      isBusyRetried = false;
      schedule(0);
    },
    resultFor(target) {
      return state.kind === "result" && isSameCandidate(state.candidate, target) ? state.evaluation : undefined;
    },
    dispose() {
      isDisposed = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
