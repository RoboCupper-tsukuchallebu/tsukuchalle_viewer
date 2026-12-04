import { classifyEvaluation, describeEvaluation, type PoseEvaluation } from "../../control/evaluatePose.ts";
import type { EvaluationState } from "./evaluationScheduler.ts";

/** 評価できないときに添える一言（Issue #48 の 5: 評価できなくても送ることは止めない）。 */
export const stillSendableText = "送ることはできます";

export const evaluationTexts = {
  idle: "照合の当たり: 位置と向きを決めると出します",
  waiting: "照合の当たり: 候補が決まるのを待っています…",
  evaluating: "照合の当たり: 評価中…",
} as const;

/** 画面に出す文と、色を決める等級（data-grade）。 */
export function presentEvaluation(state: EvaluationState): { text: string; grade: string } {
  switch (state.kind) {
    case "idle":
      return { text: evaluationTexts.idle, grade: "" };
    case "waiting":
      return { text: evaluationTexts.waiting, grade: "pending" };
    case "evaluating":
      return { text: evaluationTexts.evaluating, grade: "pending" };
    case "failed":
      return { text: `照合の当たり: 評価できない（${state.reason}）。${stillSendableText}`, grade: "unavailable" };
    case "result": {
      const grade = classifyEvaluation(state.evaluation);
      const suffix = grade === "unavailable" ? `。${stillSendableText}` : "";
      return { text: `照合の当たり: ${describeEvaluation(state.evaluation)}${suffix}`, grade };
    }
  }
}

/** 確認画面の行。今の候補の評価が出ていなければ、そのことを書く。 */
export function describeEvaluationForConfirmation(evaluation: PoseEvaluation | undefined, isYawSpecified: boolean): string {
  if (!isYawSpecified) return "照合の当たり: yaw 未指定なので評価していません";
  if (evaluation === undefined) return "照合の当たり: この候補ではまだ出ていません（評価中・評価できない）";
  return `照合の当たり: ${describeEvaluation(evaluation)}`;
}
