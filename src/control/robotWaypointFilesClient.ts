// ロボット PC の waypoint の YAML（lightnav の data/waypoints）を、service-manager の読み取り専用の API から読む（Issue #39）。
// 送るのはファイル名だけで、パスは組み立てない。名前は service-manager と同じ「平易な YAML のファイル名」だけを通す。
const requestHeaders = { "X-Requested-With": "tsukuchalle-viewer" };
const listPath = "/api/services/waypoints";
/** service-manager の WAYPOINT_FILE_NAME_PATTERN と同じ。 */
const plainFileNamePattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}\.ya?ml$/;

type Fetcher = typeof fetch;

export type RobotWaypointFile = { readonly name: string; readonly sizeBytes: number; readonly modifiedAt: string };
export type RobotWaypointOutcome<Value> = { readonly kind: "ok"; readonly value: Value } | { readonly kind: "error"; readonly message: string };

async function readErrorText(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") return body.error;
  } catch {
    // 本文が JSON でない（nginx のエラーなど）。
  }
  return null;
}

async function describeFailure(response: Response, failureText: string): Promise<string> {
  if (response.status === 404) return `${failureText}（service-manager が古い可能性があります。この API がありません。ロボット PC の service-manager を更新してください）`;
  const reason = await readErrorText(response);
  return `${failureText}（${String(response.status)}）${reason === null ? "" : `: ${reason}`}`;
}

function parseFile(value: unknown): RobotWaypointFile | null {
  if (typeof value !== "object" || value === null) return null;
  const entry = value as Record<string, unknown>;
  const name = entry["name"];
  const sizeBytes = entry["size_bytes"];
  const modifiedAt = entry["modified_at"];
  if (typeof name !== "string" || typeof sizeBytes !== "number" || typeof modifiedAt !== "string") return null;
  return { name, sizeBytes, modifiedAt };
}

export async function listRobotWaypointFiles(fetcher: Fetcher = fetch): Promise<RobotWaypointOutcome<readonly RobotWaypointFile[]>> {
  try {
    const response = await fetcher(listPath, { headers: requestHeaders, cache: "no-store" });
    if (!response.ok) return { kind: "error", message: await describeFailure(response, "ロボットの waypoint の一覧を読めませんでした") };
    const body: unknown = await response.json();
    const entries = typeof body === "object" && body !== null && "files" in body && Array.isArray(body.files) ? (body.files as unknown[]) : null;
    const files = entries?.map(parseFile) ?? null;
    if (files === null || files.some((file) => file === null)) return { kind: "error", message: "一覧の返事の形が違います（service-manager が古い可能性があります）" };
    return { kind: "ok", value: files as RobotWaypointFile[] };
  } catch {
    return { kind: "error", message: "ロボットの waypoint の一覧を読めませんでした（service-manager につながりません）" };
  }
}

/** 中身の文字列（YAML のまま）を返す。読み方の検査は呼ぶ側（parseWaypointsYaml）で行う。 */
export async function readRobotWaypointFile(name: string, fetcher: Fetcher = fetch): Promise<RobotWaypointOutcome<string>> {
  if (!plainFileNamePattern.test(name)) return { kind: "error", message: `ファイル名が使えません: ${name}` };
  try {
    const response = await fetcher(`${listPath}/${name}`, { headers: requestHeaders, cache: "no-store" });
    if (!response.ok) return { kind: "error", message: await describeFailure(response, `${name} を読めませんでした`) };
    const body: unknown = await response.json();
    const text = typeof body === "object" && body !== null && "text" in body ? body.text : undefined;
    if (typeof text !== "string") return { kind: "error", message: `${name} の返事の形が違います（service-manager が古い可能性があります）` };
    return { kind: "ok", value: text };
  } catch {
    return { kind: "error", message: `${name} を読めませんでした（service-manager につながりません）` };
  }
}
