import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PoseCandidate, PoseEvaluation } from "../src/control/evaluatePose.ts";
import { createEvaluationScheduler, evaluationTiming, type EvaluationState } from "../src/panels/initialPose/evaluationScheduler.ts";

const first = { x: 1, y: 2, yawRadians: 0.5 };
const second = { x: 3, y: 4, yawRadians: -0.5 };
const goodEvaluation: PoseEvaluation = { success: true, message: "", inlierRatio: 0.8, refinedDx: 0, refinedDy: 0, refinedDyaw: 0, wouldTrack: true };

type PendingCall = { candidate: PoseCandidate; resolve: (value: PoseEvaluation) => void; reject: (error: Error) => void };
let calls: PendingCall[];
let states: EvaluationState[];

function setUp() {
  return createEvaluationScheduler({
    evaluate: (candidate) => new Promise((resolve, reject) => { calls.push({ candidate, resolve, reject }); }),
    onChange: (state) => { states.push(state); },
  });
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  states = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("候補が落ち着いてから評価する", () => {
  test("候補が変わるたびに待ち直し、最後の候補だけを 1 回評価する", async () => {
    const scheduler = setUp();

    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs - 50);
    scheduler.setCandidate(second);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs - 50);
    expect(calls).toHaveLength(0);
    expect(scheduler.state.kind).toBe("waiting");
    await vi.advanceTimersByTimeAsync(50);

    expect(calls.map((call) => call.candidate)).toEqual([second]);
    expect(scheduler.state.kind).toBe("evaluating");
    calls[0]?.resolve(goodEvaluation);
    await settle();
    expect(scheduler.state).toEqual({ kind: "result", candidate: second, evaluation: goodEvaluation });
    expect(scheduler.resultFor(second)).toEqual(goodEvaluation);
    expect(scheduler.resultFor(first)).toBeUndefined();
    scheduler.dispose();
  });

  test("同じ値の候補を入れ直しても評価し直さない", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);
    calls[0]?.resolve(goodEvaluation);
    await settle();

    scheduler.setCandidate({ ...first });
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs * 2);

    expect(calls).toHaveLength(1);
    expect(scheduler.state.kind).toBe("result");
    scheduler.dispose();
  });

  test("評価の途中で候補が変わったら、同時には送らず、返ってきた古い結果を捨てて新しい候補で評価し直す", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    scheduler.setCandidate(second);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs * 3);
    expect(calls).toHaveLength(1);
    calls[0]?.resolve(goodEvaluation);
    await settle();
    expect(scheduler.resultFor(first)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    expect(calls.map((call) => call.candidate)).toEqual([first, second]);
    scheduler.dispose();
  });

  test("busy が返ったら、少し待って 1 回だけ評価し直す", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);
    const busy = { ...goodEvaluation, success: false, message: "busy" };
    calls[0]?.resolve(busy);
    await settle();
    expect(scheduler.state.kind).not.toBe("result");
    await vi.advanceTimersByTimeAsync(evaluationTiming.busyRetryMs);
    expect(calls).toHaveLength(2);
    calls[1]?.resolve(busy);
    await settle();
    await vi.advanceTimersByTimeAsync(evaluationTiming.busyRetryMs * 2);

    expect(calls).toHaveLength(2);
    expect(scheduler.state).toEqual({ kind: "result", candidate: first, evaluation: busy });
    scheduler.dispose();
  });

  test("呼び出しの失敗は理由つきの failed にする", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);
    calls[0]?.reject(new Error("サービスまたは型がありません"));
    await settle();

    expect(scheduler.state).toEqual({ kind: "failed", candidate: first, reason: "サービスまたは型がありません" });
    scheduler.dispose();
  });

  test("候補が無くなれば idle に戻り、待っていた評価は送らない", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    scheduler.setCandidate(undefined);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs * 2);

    expect(calls).toHaveLength(0);
    expect(scheduler.state.kind).toBe("idle");
    scheduler.dispose();
  });

  test("もう一度評価すると、同じ候補でも評価し直す", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);
    calls[0]?.resolve(goodEvaluation);
    await settle();

    scheduler.reevaluate();
    await vi.advanceTimersByTimeAsync(0);

    expect(calls).toHaveLength(2);
    scheduler.dispose();
  });

  test("評価中にもう一度評価を押すと、返ってきたあとで評価し直す", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);

    scheduler.reevaluate();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    calls[0]?.resolve(goodEvaluation);
    await settle();
    await vi.advanceTimersByTimeAsync(0);

    expect(calls).toHaveLength(2);
    scheduler.dispose();
  });

  test("dispose のあとは評価も通知もしない", async () => {
    const scheduler = setUp();
    scheduler.setCandidate(first);
    await vi.advanceTimersByTimeAsync(evaluationTiming.debounceMs);
    scheduler.dispose();
    const countBefore = states.length;
    calls[0]?.resolve(goodEvaluation);
    await settle();

    expect(states).toHaveLength(countBefore);
  });
});
