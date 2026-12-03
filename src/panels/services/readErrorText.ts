// service-manager が断ったときの理由（本文の error）を読む。読めなければ HTTP の番号だけを返す。

export async function readErrorText(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const error = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["error"] : undefined;
    return typeof error === "string" ? error : `HTTP ${String(response.status)}`;
  } catch {
    return `HTTP ${String(response.status)}`;
  }
}
