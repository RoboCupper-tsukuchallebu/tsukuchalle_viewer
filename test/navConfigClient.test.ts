import { describe, expect, test, vi } from "vitest";
import { readNavConfig, readNavLifecycle, restartNav, saveNavConfig } from "../src/control/navConfigClient.ts";
import type { NavConfigChange, NavConfigSnapshot } from "../src/control/navConfig.ts";
import { tuningItems } from "../src/control/lightnavTuning.ts";

const sha256 = "b".repeat(64);
const snapshot: NavConfigSnapshot = { sha256, values: new Map(), sources: new Map(), unreadableNames: new Set(), isWritable: true };
const vMax = tuningItems.find((item) => item.shortName === "v_max");
const changes: NavConfigChange[] = vMax === undefined ? [] : [{ item: vMax, before: 0.3, after: 0.5 }];

const responding = (status: number, body: unknown): typeof fetch =>
  vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

describe("設定ファイルを読む", () => {
  test("GET /api/services/nav/config に、CSRF 対策の見出しを付けて、キャッシュを使わずに読む", async () => {
    const fetcher = responding(200, { sha256, values: {}, sources: {}, unreadable: [], writable: true });
    const outcome = await readNavConfig(fetcher);
    expect(outcome.kind).toBe("ok");
    expect(fetcher).toHaveBeenCalledWith("/api/services/nav/config", { headers: { "X-Requested-With": "tsukuchalle-viewer" }, cache: "no-store" });
  });

  test("409 は service-manager の理由を添え、形が違う返事・つながらないときは別の文にする", async () => {
    const conflict = await readNavConfig(responding(409, { error: "robot.yaml was not found" }));
    expect(conflict).toEqual({ kind: "error", message: "設定ファイルを読めませんでした（409）: robot.yaml was not found" });
    expect((await readNavConfig(responding(200, { nope: 1 }))).kind).toBe("error");
    const unreachable = await readNavConfig(vi.fn().mockRejectedValue(new Error("network")));
    expect(unreachable.kind === "error" && unreachable.message).toContain("つながりません");
  });
});

describe("保存する", () => {
  test("POST に、ハッシュと変更だけの JSON を送り、差分を返す", async () => {
    const fetcher = responding(200, { ok: true, backup: "robot.local.yaml.bak-x-viewer", sha256, diff: "+x\n", changes: [{ node: "controller_node", name: "v_max", before: 0.3, after: 0.5 }] });
    const outcome = await saveNavConfig(snapshot, changes, fetcher);
    expect(outcome.kind === "ok" && outcome.value.diff).toBe("+x\n");
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/services/nav/config");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "X-Requested-With": "tsukuchalle-viewer", "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ base_sha256: sha256, changes: [{ node: "controller_node", name: "v_max", value: 0.5 }] });
  });

  test("409 のときは、保存していないことと理由を言う。返事が無いときは、書き換わったか分からないと言う", async () => {
    const conflict = await saveNavConfig(snapshot, changes, responding(409, { error: "robot.yaml or robot.local.yaml changed after it was read: read it again" }));
    expect(conflict.kind === "error" && conflict.message).toContain("保存していません");
    expect(conflict.kind === "error" && conflict.message).toContain("changed after it was read");
    const lost = await saveNavConfig(snapshot, changes, vi.fn().mockRejectedValue(new Error("network")));
    expect(lost.kind === "error" && lost.message).toContain("書き換わったか分かりません");
  });
});

describe("nav を起動し直す", () => {
  test("POST /api/services/nav/restart を本文なしで送る", async () => {
    const fetcher = responding(200, { ok: true });
    expect((await restartNav(fetcher)).kind).toBe("ok");
    expect(fetcher).toHaveBeenCalledWith("/api/services/nav/restart", { method: "POST", headers: { "X-Requested-With": "tsukuchalle-viewer" } });
  });

  test("止まっている nav・走行中の mission は 409 で断られ、その理由を出す", async () => {
    const stopped = await restartNav(responding(409, { error: "nav is not running: start it instead" }));
    expect(stopped.kind === "error" && stopped.message).toContain("nav is not running");
    const running = await restartNav(responding(409, { error: "a mission is running (FOLLOWING): stop it first, nav was not restarted" }));
    expect(running.kind === "error" && running.message).toContain("a mission is running (FOLLOWING)");
  });
});

describe("ノードの状態", () => {
  test("GET /api/services/nav/lifecycle を読み、すべて active かを返す", async () => {
    const fetcher = responding(200, { nodes: { controller_node: "active", planner_node: null }, all_active: false });
    const outcome = await readNavLifecycle(fetcher);
    expect(outcome.kind === "ok" && outcome.value.isAllActive).toBe(false);
    expect(outcome.kind === "ok" && outcome.value.nodes.get("planner_node")).toBeNull();
    expect(fetcher).toHaveBeenCalledWith("/api/services/nav/lifecycle", { headers: { "X-Requested-With": "tsukuchalle-viewer" }, cache: "no-store" });
  });

  test("形が違う返事・つながらないときはエラー", async () => {
    expect((await readNavLifecycle(responding(200, { nope: 1 }))).kind).toBe("error");
    expect((await readNavLifecycle(vi.fn().mockRejectedValue(new Error("network")) as unknown as typeof fetch)).kind).toBe("error");
  });
});
