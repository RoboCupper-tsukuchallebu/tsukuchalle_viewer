import { describe, expect, it, vi } from "vitest";
import { activeMapSource, fetchMapFile, mapFileNames, mapFileUrl } from "../src/control/mapFilesClient.ts";

function respond(status: number, body: unknown, bytes?: ArrayBuffer): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => (body === undefined ? Promise.reject(new Error("not json")) : Promise.resolve(body)),
    arrayBuffer: () => Promise.resolve(bytes ?? new ArrayBuffer(0)),
  } as unknown as Response;
}

describe("mapFileUrl", () => {
  it("現在の地図は /api/services/active_map/<ファイル>、保存した地図は /api/services/maps/<名前>/<ファイル>", () => {
    expect(mapFileUrl(activeMapSource, mapFileNames.points)).toBe("/api/services/active_map/map.pcd");
    expect(mapFileUrl({ kind: "saved", name: "course_A-1" }, mapFileNames.trajectory)).toBe("/api/services/maps/course_A-1/trajectory.csv");
  });

  it.each(["", "..", "a/b", "a b", "a.b", ".saving-x", "a%2fb", "x".repeat(65), "地図", "a\n"])("規則に合わない名前 %j は URL にしない", (name) => {
    expect(mapFileUrl({ kind: "saved", name }, mapFileNames.points)).toBeUndefined();
  });
});

describe("fetchMapFile", () => {
  it("バイト列を返し、要求には X-Requested-With を付けてキャッシュを使わない", async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const fetcher = vi.fn().mockResolvedValue(respond(200, undefined, bytes));

    const outcome = await fetchMapFile(activeMapSource, mapFileNames.points, { fetcher });

    expect(outcome).toEqual({ kind: "ok", value: bytes });
    expect(fetcher).toHaveBeenCalledWith("/api/services/active_map/map.pcd", expect.objectContaining({ headers: { "X-Requested-With": "tsukuchalle-viewer" }, cache: "no-store" }));
  });

  it("名前が規則に合わなければ、送らずにエラーにする", async () => {
    const fetcher = vi.fn();

    const outcome = await fetchMapFile({ kind: "saved", name: "../x" }, mapFileNames.points, { fetcher });

    expect(outcome.kind).toBe("error");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("ファイルが無い（404 と理由つき）なら、無いと言う", async () => {
    const fetcher = vi.fn().mockResolvedValue(respond(404, { error: "trajectory.csv was not found" }));

    const outcome = await fetchMapFile({ kind: "saved", name: "course" }, mapFileNames.trajectory, { fetcher });

    expect(outcome).toEqual({ kind: "error", message: "trajectory.csv（保存した地図 course）がありません（trajectory.csv was not found）" });
  });

  it("この API が無い古い service-manager（404 の not found）なら、更新を勧める", async () => {
    const fetcher = vi.fn().mockResolvedValue(respond(404, { error: "not found" }));

    const outcome = await fetchMapFile(activeMapSource, mapFileNames.points, { fetcher });

    expect(outcome.kind === "error" && outcome.message).toContain("service-manager が古い可能性");
  });

  it("409 などは状態と理由を出す", async () => {
    const fetcher = vi.fn().mockResolvedValue(respond(409, { error: "map.pcd is too large" }));

    const outcome = await fetchMapFile(activeMapSource, mapFileNames.points, { fetcher });

    expect(outcome).toEqual({ kind: "error", message: "map.pcd（現在の地図（data/map））を読めませんでした（409）: map.pcd is too large" });
  });

  it("つながらないときは、つながらないと言う", async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    const outcome = await fetchMapFile(activeMapSource, mapFileNames.points, { fetcher });

    expect(outcome.kind === "error" && outcome.message).toContain("service-manager につながりません");
  });

  it("中止（AbortError）はエラーにせず投げ直す", async () => {
    const fetcher = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));

    await expect(fetchMapFile(activeMapSource, mapFileNames.points, { fetcher })).rejects.toThrow("aborted");
  });
});
