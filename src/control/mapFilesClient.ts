// ロボット PC の lightnav の地図ファイル（data/map と data/maps/<名前>/ の map.pcd・trajectory.csv）を、service-manager の読み取り専用の API から読む（Issue #53）。
// 送るのはファイル名と保存した地図の名前だけで、パスは組み立てない。名前は service-manager と同じ規則だけを通す。
const requestHeaders = { "X-Requested-With": "tsukuchalle-viewer" };
const activeMapPath = "/api/services/active_map";
const savedMapsPath = "/api/services/maps";
/** lightnav の保存した地図の名前の規則（service-manager の SAVED_MAP_NAME_PATTERN と同じ）。 */
const savedMapNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

export const mapFileNames = { points: "map.pcd", trajectory: "trajectory.csv" } as const;
export type MapFileName = (typeof mapFileNames)[keyof typeof mapFileNames];

/** 現在の地図（data/map）か、保存した地図（data/maps/<名前>）。 */
export type MapSource = { readonly kind: "active" } | { readonly kind: "saved"; readonly name: string };
export const activeMapSource: MapSource = { kind: "active" };

type Fetcher = typeof fetch;
export type MapFileOutcome<Value> = { readonly kind: "ok"; readonly value: Value } | { readonly kind: "error"; readonly message: string };

/** 要求の URL。保存した地図の名前が規則に合わなければ undefined（送らない）。 */
export function mapFileUrl(source: MapSource, fileName: MapFileName): string | undefined {
  if (source.kind === "active") return `${activeMapPath}/${fileName}`;
  return savedMapNamePattern.test(source.name) ? `${savedMapsPath}/${source.name}/${fileName}` : undefined;
}

export function describeMapSource(source: MapSource): string {
  return source.kind === "active" ? "現在の地図（data/map）" : `保存した地図 ${source.name}`;
}

async function readErrorText(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") return body.error;
  } catch {
    // 本文が JSON でない（nginx のエラーなど）。
  }
  return null;
}

async function describeFailure(response: Response, label: string): Promise<string> {
  const reason = await readErrorText(response);
  // この API が無い古い service-manager は、どのパスにも "not found" だけを返す。ファイルが無いときの理由（"map.pcd was not found" など）とは違う。
  if (response.status === 404 && (reason === null || reason === "not found")) {
    return `${label}を読めませんでした（service-manager が古い可能性があります。この API がありません。ロボット PC の service-manager を更新してください）`;
  }
  if (response.status === 404) return `${label}がありません（${reason ?? "404"}）`;
  return `${label}を読めませんでした（${String(response.status)}）${reason === null ? "" : `: ${reason}`}`;
}

/** 地図ファイルの中身（バイト列）を読む。読み方の検査は呼ぶ側（parsePcd・parseTrajectoryCsv）で行う。 */
export async function fetchMapFile(source: MapSource, fileName: MapFileName, options: { fetcher?: Fetcher; signal?: AbortSignal } = {}): Promise<MapFileOutcome<ArrayBuffer>> {
  const label = `${fileName}（${describeMapSource(source)}）`;
  const url = mapFileUrl(source, fileName);
  if (url === undefined) return { kind: "error", message: `地図の名前が使えません: ${source.kind === "saved" ? source.name : ""}` };
  try {
    const response = await (options.fetcher ?? fetch)(url, { headers: requestHeaders, cache: "no-store", ...(options.signal ? { signal: options.signal } : {}) });
    if (!response.ok) return { kind: "error", message: await describeFailure(response, label) };
    return { kind: "ok", value: await response.arrayBuffer() };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return { kind: "error", message: `${label}を読めませんでした（service-manager につながりません）` };
  }
}
