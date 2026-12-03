// @vitest-environment happy-dom

import { expect, test, vi } from "vitest";
import { WriteGate } from "../src/control/writeGate.ts";
import type { PanelContext } from "../src/layout/panelContext.ts";
import { mountPanel } from "../src/panels/services/index.ts";

test("書き込みの許可と確認を経てサービスを操作する", async () => {
  const gate = new WriteGate();
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([{ id: "drive", running: false, started_at: null, image_tag: null }]) });
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div"); document.body.append(panel);
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  await vi.waitFor(() => { expect(panel.querySelector<HTMLButtonElement>("section button")).not.toBeNull(); });
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(true);
  gate.enable();
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("モーターはゲームパッドの Start まで動かない");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(fetchMock).toHaveBeenCalledWith("/api/services/drive/start", expect.objectContaining({ method: "POST" })); });
  dispose(); panel.remove(); vi.unstubAllGlobals();
});

test("状態取得が完了するまで次のポーリングを開始しない", async () => {
  vi.useFakeTimers();
  let completeFetch: ((value: { ok: boolean; json: () => Promise<unknown[]> }) => void) | undefined;
  const fetchMock = vi.fn().mockImplementation(() => new Promise((resolve) => { completeFetch = resolve; }));
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div");
  document.body.append(panel);
  const dispose = mountPanel(panel, { writeGate: new WriteGate() } as PanelContext);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  completeFetch?.({ ok: true, json: () => Promise.resolve([]) });
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  dispose(); panel.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
});

const stoppedLocalization = { id: "localization", running: false, started_at: null, image_tag: null, mode: null, params: null };

function mountWithServices(services: unknown[], gate = new WriteGate()) {
  const fetchMock = vi.fn().mockImplementation((_url: string, init?: { method?: string }) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init?.method === "POST" ? { ok: true } : services) }));
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div");
  document.body.append(panel);
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  return { panel, fetchMock, gate, cleanUp: () => { dispose(); panel.remove(); vi.unstubAllGlobals(); } };
}

function chooseOption(panel: HTMLElement, labelText: string, identifier: string) {
  const label = [...panel.querySelectorAll("label")].find((element) => element.textContent.startsWith(labelText));
  const select = label?.querySelector("select");
  if (!select) throw new Error(`${labelText} の選択欄が無い`);
  select.value = identifier;
  select.dispatchEvent(new Event("change"));
}

function startRequestBodies(fetchMock: ReturnType<typeof vi.fn>) {
  const calls = fetchMock.mock.calls as [string, { method?: string; body?: string; headers: Record<string, string> }][];
  return calls.filter(([url, init]) => url === "/api/services/localization/start" && init.method === "POST");
}

test("localization の選択欄は 3 つの設定と 2 つのモードだけで、既定は自己位置推定と屋外 GNSS あり", async () => {
  const { panel, cleanUp } = mountWithServices([stoppedLocalization]);
  await vi.waitFor(() => { expect(panel.querySelector('[data-control="localization-options"]')).not.toBeNull(); });
  const selects = panel.querySelectorAll("select");
  expect([...(selects[0]?.options ?? [])].map((option) => option.value)).toEqual(["localization", "mapping"]);
  expect([...(selects[1]?.options ?? [])].map((option) => option.value)).toEqual(["robot", "outdoor_nognss", "indoor"]);
  expect([selects[0]?.value, selects[1]?.value]).toEqual(["localization", "robot"]);
  expect(panel.querySelector('[data-control="map-save-notice"]')).toBeNull();
  cleanUp();
});

test("選んだモードと設定を確認画面に出し、識別子だけを JSON で送る", async () => {
  const { panel, fetchMock, gate, cleanUp } = mountWithServices([stoppedLocalization]);
  await vi.waitFor(() => { expect(panel.querySelector("select")).not.toBeNull(); });
  gate.enable();
  chooseOption(panel, "モード", "mapping");
  chooseOption(panel, "設定", "indoor");
  expect(panel.querySelector('[data-control="map-save-notice"]')?.textContent).toContain("data/maps/<名前>/");
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("地図作成");
  expect(dialog?.textContent).toContain("localization_indoor.yaml");
  // lightweight-nav-stack#134 から、地図作成の保存は data/map を上書きしない。
  expect(dialog?.textContent).toContain("data/map は上書きしません");
  expect(startRequestBodies(fetchMock)).toHaveLength(0);
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(startRequestBodies(fetchMock)).toHaveLength(1); });
  const [, init] = startRequestBodies(fetchMock)[0] ?? [];
  expect(init?.body).toBe(JSON.stringify({ mode: "mapping", params: "indoor" }));
  expect(init?.headers).toEqual({ "X-Requested-With": "tsukuchalle-viewer", "Content-Type": "application/json" });
  cleanUp();
});

test("自己位置推定を選んだときは地図を上書きする旨を出さない", async () => {
  const { panel, fetchMock, gate, cleanUp } = mountWithServices([stoppedLocalization]);
  await vi.waitFor(() => { expect(panel.querySelector("select")).not.toBeNull(); });
  gate.enable();
  chooseOption(panel, "設定", "outdoor_nognss");
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("data/map");
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(startRequestBodies(fetchMock)).toHaveLength(1); });
  expect(startRequestBodies(fetchMock)[0]?.[1].body).toBe(JSON.stringify({ mode: "localization", params: "outdoor_nognss" }));
  cleanUp();
});

test("動いている localization のモードと設定を表示し、選択欄は出さず、止めるときは保存先を出す", async () => {
  const running = { ...stoppedLocalization, running: true, started_at: "2026-12-02T00:00:00Z", image_tag: "example", mode: "mapping", params: "indoor" };
  const { panel, fetchMock, gate, cleanUp } = mountWithServices([running]);
  await vi.waitFor(() => { expect(panel.querySelector<HTMLButtonElement>("section button")).not.toBeNull(); });
  expect(panel.textContent).toContain("モード: 地図作成");
  expect(panel.textContent).toContain("設定: 室内");
  expect(panel.querySelector("select")).toBeNull();
  expect(panel.querySelector('[data-control="map-save-notice"]')).not.toBeNull();
  gate.enable();
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("保存先: data/maps/map-<日時>/");
  // 地図作成の停止は、保存（save_map）を先に送る。停止はその結果を待ってから。
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]); });
  cleanUp();
});

test("識別子が分からない（手で起動した）localization は「不明」と表示する", async () => {
  const running = { ...stoppedLocalization, running: true, image_tag: "example", mode: "localization", params: null };
  const { panel, cleanUp } = mountWithServices([running]);
  await vi.waitFor(() => { expect(panel.textContent).toContain("稼働中"); });
  expect(panel.textContent).toContain("モード: 自己位置推定");
  expect(panel.textContent).toContain("設定: 不明");
  cleanUp();
});

test("409 のときは先に停止する旨を出す", async () => {
  const gate = new WriteGate();
  const fetchMock = vi.fn().mockImplementation((_url: string, init?: { method?: string }) =>
    Promise.resolve(init?.method === "POST" ? { ok: false, status: 409, json: () => Promise.resolve({}) } : { ok: true, status: 200, json: () => Promise.resolve([stoppedLocalization]) }));
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div"); document.body.append(panel);
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  await vi.waitFor(() => { expect(panel.querySelector<HTMLButtonElement>("section button")).not.toBeNull(); });
  gate.enable();
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(panel.querySelector('[role="status"]')?.textContent).toContain("先に停止してください"); });
  dispose(); panel.remove(); vi.unstubAllGlobals();
});

test("状態が変わらない間は描き直さず、開いている選択欄を壊さない。操作が終わればボタンは再び押せる", async () => {
  vi.useFakeTimers();
  const { panel, gate, cleanUp } = mountWithServices([stoppedLocalization]);
  await vi.advanceTimersByTimeAsync(100);
  gate.enable();
  const selectBefore = panel.querySelector("select");
  await vi.advanceTimersByTimeAsync(6000);
  expect(panel.querySelector("select")).toBe(selectBefore);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.advanceTimersByTimeAsync(100);
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(false);
  cleanUp(); vi.useRealTimers();
});


// --- 止める前の save_map ---

const runningMapping = { ...stoppedLocalization, running: true, started_at: "2026-12-02T00:00:00Z", image_tag: "example", mode: "mapping", params: "indoor" };
const idleSaveMap = { state: "idle", message: null, loop_closures: null, elapsed_seconds: null };
const savedWithLoops = { state: "succeeded", message: "saved 120 keyframes, 98000 map points to /data/map; loop closures: 4; 187.3 s", loop_closures: "4", elapsed_seconds: 187 };

function postedPaths(fetchMock: ReturnType<typeof vi.fn>): string[] {
  const calls = fetchMock.mock.calls as [string, { method?: string } | undefined][];
  return calls.filter(([, init]) => init?.method === "POST").map(([url]) => url);
}

const stoppedDrive = { id: "drive", running: false, started_at: null, image_tag: "example" };

// GET /api/services が返す localization の save_map は、時計で進む。マウントから 2 秒ごとに saveMapStates の次の値になる（最後の値は続く）。
// 画面の更新と保存待ちの 2 つが読むので、読んだ回数ではなく時計で決める。偽の時計（vi.useFakeTimers）のときだけ進む。
function mountMappingWithSaveMap(saveMapStates: unknown[], options: { saveMapResponse?: { ok: boolean; status: number }; otherServices?: unknown[] } = {}) {
  const mountedAt = Date.now();
  const fetchMock = vi.fn().mockImplementation((url: string, init?: { method?: string }) => {
    if (init?.method === "POST") {
      const response = url.endsWith("/save_map") ? options.saveMapResponse ?? { ok: true, status: 202 } : { ok: true, status: 200 };
      return Promise.resolve({ ...response, json: () => Promise.resolve({ ok: response.ok }) });
    }
    const saveMap = saveMapStates[Math.min(Math.floor((Date.now() - mountedAt) / 2000), saveMapStates.length - 1)];
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([...(options.otherServices ?? []), { ...runningMapping, save_map: saveMap }]) });
  });
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div");
  document.body.append(panel);
  const gate = new WriteGate();
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  gate.enable();
  return { panel, fetchMock, gate, cleanUp: () => { dispose(); panel.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); document.querySelector(".confirm-overlay")?.remove(); } };
}

function stopRequestBodies(fetchMock: ReturnType<typeof vi.fn>): (string | undefined)[] {
  const calls = fetchMock.mock.calls as [string, { method?: string; body?: string }][];
  return calls.filter(([url, init]) => url === "/api/services/localization/stop" && init.method === "POST").map(([, init]) => init.body);
}

function statusText(panel: HTMLElement): string {
  return panel.querySelector('[role="status"]')?.textContent ?? "";
}

async function openStopDialog(panel: HTMLElement) {
  await vi.waitFor(() => { expect(panel.querySelector<HTMLButtonElement>("section button")).not.toBeNull(); });
  panel.querySelector<HTMLButtonElement>("section button")?.click();
}

function confirmDialog() {
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
}

test("mapping の停止の確認画面は、常に「ループクロージャ付きで保存してから止める」流れで、機体を止める旨と設定の条件を書く", async () => {
  const { panel, cleanUp } = mountMappingWithSaveMap([idleSaveMap]);
  await openStopDialog(panel);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("機体を止めてから");
  expect(dialog?.textContent).toContain("loop_closure_enabled");
  expect(dialog?.querySelector('[data-role="confirm"]')?.textContent).toBe("ループクロージャ付きで保存してから止める");
  expect(dialog?.querySelector('input[type="checkbox"]')).toBeNull();
  cleanUp();
});

test("localization モードの停止は今のまま（保存の流れを出さず、本文なしの停止だけを送る）", async () => {
  const localizationMode = { ...runningMapping, mode: "localization", save_map: idleSaveMap };
  const fetchMock = vi.fn().mockImplementation((_url: string, init?: { method?: string }) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(init?.method === "POST" ? { ok: true } : [localizationMode]) }));
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div"); document.body.append(panel);
  const gate = new WriteGate();
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  gate.enable();
  await openStopDialog(panel);
  expect(document.querySelector('[data-role="confirm"]')?.textContent).toBe("停止");
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("save_map");
  confirmDialog();
  await vi.waitFor(() => { expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/stop"]); });
  expect(fetchMock).toHaveBeenCalledWith("/api/services/localization/stop", { method: "POST", headers: { "X-Requested-With": "tsukuchalle-viewer" } });
  dispose(); panel.remove(); vi.unstubAllGlobals();
});

test("保存が終わるまで止めず、進行を出し、成功してから停止を送る", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([idleSaveMap, { ...idleSaveMap, state: "running", elapsed_seconds: 40 }, savedWithLoops]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("地図の保存を始めました");
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  // 進行は localization の行に出る（message は、ほかのサービスの結果のために空けておく）。
  expect(panel.querySelector('[data-control="save-map-status"]')?.textContent).toContain("経過 40 秒");
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map", "/api/services/localization/stop"]);
  expect(stopRequestBodies(fetchMock)).toEqual([undefined]);
  expect(statusText(panel)).toContain("loop closures: 4");
  expect(statusText(panel)).toContain("停止しました。");
  expect(statusText(panel)).not.toContain("行われませんでした");
  cleanUp();
});

test("ノードがループを閉じなかった（loop closures: off）ときは、その旨を結果に添える", async () => {
  vi.useFakeTimers();
  const saved = { state: "succeeded", message: "saved 3 keyframes, 10 map points to /data/map; loop closures: off; 1.0 s", loop_closures: "off", elapsed_seconds: 1 };
  const { panel, cleanUp } = mountMappingWithSaveMap([idleSaveMap, saved]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2100);
  expect(statusText(panel)).toContain("ループ閉じ込みは行われませんでした");
  cleanUp();
});

test("保存に失敗したら止めず、「止めない」を選ぶと停止を送らない", async () => {
  vi.useFakeTimers();
  const failed = { state: "failed", message: "batch optimization with loop closures failed", loop_closures: null, elapsed_seconds: 30 };
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([idleSaveMap, failed]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2100);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("batch optimization with loop closures failed");
  expect(dialog?.textContent).toContain("ループ閉じ込みなしの保存になります");
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(dialog?.textContent).not.toContain("時間切れです");
  document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("停止はしていません");
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(false);
  cleanUp();
});

test("時間切れのあとは警告を出し、「ループなしで止める」を選べば without_loop_closure つきで停止を送る", async () => {
  vi.useFakeTimers();
  const failed = { state: "failed", message: "no response within 900 s (the node may still be saving)", loop_closures: null, timed_out: true, elapsed_seconds: 900 };
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([idleSaveMap, failed]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2100);
  expect(document.querySelector(".confirm-warning")?.textContent).toContain("ノードは保存を続けている可能性があります");
  expect(document.querySelector(".confirm-warning")?.textContent).toContain("45 秒");
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map", "/api/services/localization/stop"]);
  expect(stopRequestBodies(fetchMock)).toEqual([JSON.stringify({ without_loop_closure: true })]);
  const stopInit = (fetchMock.mock.calls as [string, { method?: string; headers?: Record<string, string> }][]).find(([url]) => url.endsWith("/stop"))?.[1];
  expect(stopInit?.headers).toEqual({ "X-Requested-With": "tsukuchalle-viewer", "Content-Type": "application/json" });
  cleanUp();
});

test("時間切れでない失敗の確認には、時間切れの警告を出さない", async () => {
  vi.useFakeTimers();
  const failed = { state: "failed", message: "not in mapping mode", loop_closures: null, timed_out: false, elapsed_seconds: 1 };
  const { panel, cleanUp } = mountMappingWithSaveMap([idleSaveMap, failed]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2100);
  expect(document.querySelector(".confirm-warning")).toBeNull();
  cleanUp();
});

test("停止が 409（保存が成功していない）のときは、その旨を出す", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([savedWithLoops]);
  fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
    if (init?.method === "POST") return Promise.resolve({ ok: !url.endsWith("/stop"), status: url.endsWith("/stop") ? 409 : 202, json: () => Promise.resolve({}) });
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([{ ...runningMapping, save_map: savedWithLoops }]) });
  });
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/stop"]);
  expect(statusText(panel)).toContain("保存が成功していません");
  cleanUp();
});

test("保存を始められなかった（409 など）ときは停止を送らない", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([idleSaveMap], { saveMapResponse: { ok: false, status: 409 } });
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("停止はしていません");
  cleanUp();
});

test("状態を続けて読めないときは、止めずに待つのをやめる", async () => {
  vi.useFakeTimers();
  let polls = 0;
  const fetchMock = vi.fn().mockImplementation((_url: string, init?: { method?: string }) => {
    if (init?.method === "POST") return Promise.resolve({ ok: true, status: 202, json: () => Promise.resolve({ ok: true }) });
    polls += 1;
    return polls === 1
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([{ ...runningMapping, save_map: idleSaveMap }]) })
      : Promise.reject(new Error("network"));
  });
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div"); document.body.append(panel);
  const gate = new WriteGate();
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  gate.enable();
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2000 * 6);
  // 待つのをやめたあとの状態取得も失敗するので、最後の文は「取得できません」になる。どちらでも停止は送らない。
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("取得できません");
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(false);
  dispose(); panel.remove(); vi.unstubAllGlobals(); vi.useRealTimers();
});

test("保存中（ページを開き直した場合を含む）は停止を押せず、進行を行に出す。終われば結果を出し、保存済みなら保存を送らず停止だけを送る", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([{ ...idleSaveMap, state: "running", elapsed_seconds: 75 }, savedWithLoops]);
  await vi.advanceTimersByTimeAsync(100);
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(true);
  expect(panel.querySelector('[data-control="save-map-status"]')?.textContent).toContain("経過 75 秒");
  await vi.advanceTimersByTimeAsync(2000);
  expect(panel.querySelector<HTMLButtonElement>("section button")?.disabled).toBe(false);
  expect(panel.querySelector('[data-control="save-map-status"]')?.textContent).toContain("loop closures: 4");
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("保存は済んでいます");
  expect(document.querySelector('[data-role="confirm"]')?.textContent).toBe("停止");
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/stop"]);
  cleanUp();
});

test("古い service-manager（save_map が無い）でも、mapping の停止の確認画面は保存の流れで出る", async () => {
  const { panel, cleanUp } = mountMappingWithSaveMap([undefined]);
  await openStopDialog(panel);
  expect(document.querySelector('[data-role="confirm"]')?.textContent).toBe("ループクロージャ付きで保存してから止める");
  cleanUp();
});

test("保存を待つ間に localization が外から止まって idle に戻ったら、失敗の確認は出さず、停止も送らない", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([idleSaveMap, idleSaveMap]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2100);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("止まった可能性");
  cleanUp();
});

test("保存を待つ間（分の単位）も、ほかのサービスの操作と定期の更新は続き、塞がるのは localization の行だけ", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, cleanUp } = mountMappingWithSaveMap([idleSaveMap, { ...idleSaveMap, state: "running", elapsed_seconds: 90 }], { otherServices: [stoppedDrive] });
  await vi.advanceTimersByTimeAsync(100);
  const [driveRow, localizationRow] = [...panel.querySelectorAll("section")];
  localizationRow?.querySelector("button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(panel.querySelectorAll("section")[1]?.querySelector("button")?.disabled).toBe(true);
  expect(panel.querySelectorAll("section")[0]?.querySelector("button")?.disabled).toBe(false);
  // 定期の更新は止まらない（保存待ちの読み取りとは別に、2 秒ごとに読む）。
  const readsBefore = (fetchMock.mock.calls as [string, { method?: string } | undefined][]).filter(([, init]) => init?.method !== "POST").length;
  await vi.advanceTimersByTimeAsync(6000);
  const readsAfter = (fetchMock.mock.calls as [string, { method?: string } | undefined][]).filter(([, init]) => init?.method !== "POST").length;
  expect(readsAfter - readsBefore).toBeGreaterThanOrEqual(5);
  expect(panel.querySelector('[data-control="save-map-status"]')?.textContent).toContain("経過 90 秒");
  // drive は、保存の途中でも確認を経て操作できる。
  driveRow?.querySelector("button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("モーターはゲームパッドの Start まで動かない");
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map", "/api/services/drive/start"]);
  expect(statusText(panel)).toContain("起動しました");
  expect(panel.querySelectorAll("section")[1]?.querySelector("button")?.disabled).toBe(true);
  cleanUp();
});

test("保存を待つ間に書き込みのスイッチを切ったら、保存が成功しても停止を送らない", async () => {
  vi.useFakeTimers();
  const { panel, fetchMock, gate, cleanUp } = mountMappingWithSaveMap([idleSaveMap, savedWithLoops]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  gate.disable();
  await vi.advanceTimersByTimeAsync(2500);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("書き込みが無効になったので、停止していません");
  expect(statusText(panel)).toContain("地図を保存しました");
  cleanUp();
});

test("失敗の確認を開いている間にスイッチを切ったら、「ループなしで止める」を押しても停止を送らない", async () => {
  vi.useFakeTimers();
  const failed = { state: "failed", message: "boom", loop_closures: null, timed_out: false, elapsed_seconds: 30 };
  const { panel, fetchMock, gate, cleanUp } = mountMappingWithSaveMap([idleSaveMap, failed]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2500);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("地図の保存に失敗");
  gate.disable();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  expect(postedPaths(fetchMock)).toEqual(["/api/services/localization/save_map"]);
  expect(statusText(panel)).toContain("書き込みが無効になったので、停止していません");
  cleanUp();
});

test("待つ間にスイッチが切れたら、失敗の確認も出さない", async () => {
  vi.useFakeTimers();
  const failed = { state: "failed", message: "boom", loop_closures: null, timed_out: false, elapsed_seconds: 30 };
  const { panel, gate, cleanUp } = mountMappingWithSaveMap([idleSaveMap, failed]);
  await vi.advanceTimersByTimeAsync(100);
  panel.querySelector<HTMLButtonElement>("section button")?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(100);
  gate.disable();
  await vi.advanceTimersByTimeAsync(2500);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(statusText(panel)).toContain("書き込みが無効になったので、停止していません");
  cleanUp();
});
