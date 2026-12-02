import {
  parseNavConfigSaveResult,
  parseNavConfigSnapshot,
  buildNavConfigSaveBody,
  type NavConfigChange,
  type NavConfigSaveResult,
  type NavConfigSnapshot,
} from "./navConfig.ts";

const requestHeaders = { "X-Requested-With": "tsukuchalle-viewer" };
const jsonHeaders = { ...requestHeaders, "Content-Type": "application/json" };

export type NavConfigOutcome<Value> = { readonly kind: "ok"; readonly value: Value } | { readonly kind: "error"; readonly message: string };

type Fetcher = typeof fetch;

/** service-manager が返した理由（error）を読む。読めなければ null。 */
async function readErrorText(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") {
      return body.error;
    }
  } catch {
    // 本文が JSON でない（nginx のエラーなど）。
  }
  return null;
}

async function describeFailure(response: Response, failureText: string): Promise<string> {
  const reason = await readErrorText(response);
  return `${failureText}（${String(response.status)}）${reason === null ? "" : `: ${reason}`}`;
}

export async function readNavConfig(fetcher: Fetcher = fetch): Promise<NavConfigOutcome<NavConfigSnapshot>> {
  try {
    const response = await fetcher("/api/services/nav/config", { headers: requestHeaders, cache: "no-store" });
    if (!response.ok) {
      return { kind: "error", message: await describeFailure(response, "設定ファイルを読めませんでした") };
    }
    const snapshot = parseNavConfigSnapshot(await response.json());
    return snapshot === null ? { kind: "error", message: "設定ファイルの読み取りの返事の形が違います（service-manager が古い可能性があります）" } : { kind: "ok", value: snapshot };
  } catch {
    return { kind: "error", message: "設定ファイルを読めませんでした（service-manager につながりません）" };
  }
}

export async function saveNavConfig(snapshot: NavConfigSnapshot, changes: readonly NavConfigChange[], fetcher: Fetcher = fetch): Promise<NavConfigOutcome<NavConfigSaveResult>> {
  try {
    const response = await fetcher("/api/services/nav/config", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(buildNavConfigSaveBody(snapshot, changes)),
    });
    if (!response.ok) {
      return { kind: "error", message: `${await describeFailure(response, "保存できませんでした")}。保存していません` };
    }
    const result = parseNavConfigSaveResult(await response.json());
    return result === null ? { kind: "error", message: "保存の返事の形が違います。ファイルが書き換わったか確かめてください" } : { kind: "ok", value: result };
  } catch {
    return { kind: "error", message: "保存の返事がありません。ファイルが書き換わったか分かりません。読み直して確かめてください" };
  }
}

/** nav を起動し直す。ロボットを止める操作なので、呼ぶ前に必ず確認の画面を出すこと。 */
export async function restartNav(fetcher: Fetcher = fetch): Promise<NavConfigOutcome<null>> {
  try {
    const response = await fetcher("/api/services/nav/restart", { method: "POST", headers: requestHeaders });
    if (!response.ok) {
      return { kind: "error", message: await describeFailure(response, "nav を起動し直せませんでした") };
    }
    return { kind: "ok", value: null };
  } catch {
    return { kind: "error", message: "nav を起動し直せたか分かりません。サービスの状態を確認してください" };
  }
}

export type NavLifecycle = {
  /** ノード名 → lifecycle の状態（読めなければ null）。 */
  readonly nodes: ReadonlyMap<string, string | null>;
  readonly isAllActive: boolean;
};

/** nav のノードの lifecycle の状態。起動し直したあとの成否を、compose の終了コードではなく、ノードが active になったかで見る。 */
export async function readNavLifecycle(fetcher: Fetcher = fetch): Promise<NavConfigOutcome<NavLifecycle>> {
  try {
    const response = await fetcher("/api/services/nav/lifecycle", { headers: requestHeaders, cache: "no-store" });
    if (!response.ok) {
      return { kind: "error", message: await describeFailure(response, "ノードの状態を読めませんでした") };
    }
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("nodes" in body) || typeof body.nodes !== "object" || body.nodes === null || !("all_active" in body)) {
      return { kind: "error", message: "ノードの状態の返事の形が違います" };
    }
    const nodes = new Map(Object.entries(body.nodes).map(([name, state]): [string, string | null] => [name, typeof state === "string" ? state : null]));
    return { kind: "ok", value: { nodes, isAllActive: body.all_active === true } };
  } catch {
    return { kind: "error", message: "ノードの状態を読めませんでした（service-manager につながりません）" };
  }
}
