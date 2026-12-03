import { describe, expect, it, vi } from "vitest";
import { listRobotWaypointFiles, readRobotWaypointFile } from "../src/control/robotWaypointFilesClient.ts";

const expectedHeaders = { "X-Requested-With": "tsukuchalle-viewer" };

function respond(status: number, body: unknown) {
  return vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
}

describe("listRobotWaypointFiles", () => {
  it("GET /api/services/waypoints を、見出しつき・キャッシュなしで呼び、一覧を返す", async () => {
    const fetcher = respond(200, { files: [{ name: "gamepad_20261203_100000.yaml", size_bytes: 120, modified_at: "2026-12-03T10:00:00Z" }] });

    const outcome = await listRobotWaypointFiles(fetcher);

    expect(fetcher).toHaveBeenCalledWith("/api/services/waypoints", { headers: expectedHeaders, cache: "no-store" });
    expect(outcome).toEqual({ kind: "ok", value: [{ name: "gamepad_20261203_100000.yaml", sizeBytes: 120, modifiedAt: "2026-12-03T10:00:00Z" }] });
  });

  it("形の違う返事は読めないと言う（古い service-manager の可能性）", async () => {
    expect(await listRobotWaypointFiles(respond(200, { files: "x" }))).toMatchObject({ kind: "error", message: expect.stringContaining("形が違") });
    expect(await listRobotWaypointFiles(respond(200, { files: [{ name: 3 }] }))).toMatchObject({ kind: "error" });
  });

  it("404 は service-manager が古いと伝え、409 は service-manager の理由を出す", async () => {
    expect(await listRobotWaypointFiles(respond(404, { error: "not found" }))).toMatchObject({ kind: "error", message: expect.stringContaining("古い") });
    expect(await listRobotWaypointFiles(respond(409, { error: "the waypoints directory was not found" })))
      .toMatchObject({ kind: "error", message: expect.stringContaining("the waypoints directory was not found") });
  });

  it("つながらないときは、その旨を出す", async () => {
    expect(await listRobotWaypointFiles(vi.fn().mockRejectedValue(new Error("offline")))).toMatchObject({ kind: "error", message: expect.stringContaining("つながりません") });
  });
});

describe("readRobotWaypointFile", () => {
  it("名前を 1 区切りの経路として呼び、中身の文字列を返す", async () => {
    const fetcher = respond(200, { name: "a.yaml", size_bytes: 5, text: "x: 1\n" });

    expect(await readRobotWaypointFile("a.yaml", fetcher)).toEqual({ kind: "ok", value: "x: 1\n" });
    expect(fetcher).toHaveBeenCalledWith("/api/services/waypoints/a.yaml", { headers: expectedHeaders, cache: "no-store" });
  });

  it("経路に使えない名前は、呼ばずに断る（パスを組み立てない）", async () => {
    const fetcher = respond(200, {});
    for (const name of ["../x.yaml", "a/b.yaml", "/etc/passwd", "", ".hidden.yaml", "a%2fb.yaml", "x.txt"]) {
      expect(await readRobotWaypointFile(name, fetcher), name).toMatchObject({ kind: "error" });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("text が無い返事は読めないと言う", async () => {
    expect(await readRobotWaypointFile("a.yaml", respond(200, { name: "a.yaml" }))).toMatchObject({ kind: "error", message: expect.stringContaining("形が違") });
  });
});
