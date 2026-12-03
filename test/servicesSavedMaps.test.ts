// @vitest-environment happy-dom
// 地図の保存の名前・上書きと、保存した地図の一覧・「この地図を使う」（lightweight-nav-stack#134）。

import { afterEach, expect, test, vi } from "vitest";
import { WriteGate } from "../src/control/writeGate.ts";
import type { PanelContext } from "../src/layout/panelContext.ts";
import { mountPanel } from "../src/panels/services/index.ts";

type FetchInit = { method?: string; body?: string; headers?: Record<string, string> };
type FakeResponse = { ok: boolean; status: number; body: unknown };

const idleSaveMap = { state: "idle", message: null, loop_closures: null, elapsed_seconds: null, saved_directory: null };
const runningMapping = {
  id: "localization", running: true, started_at: "2026-12-04T00:00:00Z", image_tag: "example", mode: "mapping", params: "indoor", save_map: idleSaveMap,
};
const runningLocalization = { ...runningMapping, mode: "localization" };
const savedMaps = {
  maps: [
    { name: "course", modified_at: "2026-12-03T07:00:00Z", is_replaced: false, has_map_pcd: true, has_map_yaml: true },
    { name: "map-20261203-1600-replaced", modified_at: "2026-12-03T06:00:00Z", is_replaced: true, has_map_pcd: true, has_map_yaml: true },
    { name: "broken", modified_at: "2026-12-03T05:00:00Z", is_replaced: false, has_map_pcd: false, has_map_yaml: false },
  ],
};

let cleanUps: (() => void)[] = [];
afterEach(() => {
  for (const cleanUp of cleanUps) cleanUp();
  cleanUps = [];
  document.querySelector(".confirm-overlay")?.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(options: { services: () => unknown[]; respond?: (url: string, init: FetchInit) => FakeResponse | undefined; isGateEnabled?: boolean }) {
  const fetchMock = vi.fn().mockImplementation((url: string, init: FetchInit = {}) => {
    const response = options.respond?.(url, init)
      ?? (url === "/api/services/maps" ? { ok: true, status: 200, body: savedMaps }
        : init.method === "POST" ? { ok: true, status: url.endsWith("/save_map") ? 202 : 200, body: { ok: true } }
          : { ok: true, status: 200, body: options.services() });
    return Promise.resolve({ ok: response.ok, status: response.status, json: () => Promise.resolve(response.body) });
  });
  vi.stubGlobal("fetch", fetchMock);
  const panel = document.createElement("div");
  document.body.append(panel);
  const gate = new WriteGate();
  const dispose = mountPanel(panel, { writeGate: gate } as PanelContext);
  if (options.isGateEnabled ?? true) gate.enable();
  cleanUps.push(() => { dispose(); panel.remove(); });
  return { panel, fetchMock, gate };
}

function posts(fetchMock: ReturnType<typeof vi.fn>): [string, FetchInit][] {
  return (fetchMock.mock.calls as [string, FetchInit | undefined][]).filter(([, init]) => init?.method === "POST").map(([url, init]) => [url, init ?? {}]);
}

function nameInput(panel: HTMLElement) {
  return panel.querySelector<HTMLInputElement>('[data-control="map-save-name"]');
}

function overwriteCheckbox(panel: HTMLElement) {
  return panel.querySelector<HTMLInputElement>('[data-control="map-save-overwrite"]');
}

function typeName(panel: HTMLElement, name: string) {
  const input = nameInput(panel);
  if (!input) throw new Error("名前の欄が無い");
  input.value = name;
  input.dispatchEvent(new Event("input"));
}

function stopButton(panel: HTMLElement) {
  return panel.querySelector<HTMLButtonElement>("section button");
}

function dialogText(): string {
  return document.querySelector('[role="dialog"]')?.textContent ?? "";
}

function confirmDialog() {
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
}

function statusText(panel: HTMLElement): string {
  return panel.querySelector('[role="status"]')?.textContent ?? "";
}

// --- 名前と「上書きする」 ---

test("地図作成中は、localization の行に名前の欄と「上書きする」（既定は外す）を出す", async () => {
  const { panel } = mount({ services: () => [runningMapping] });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  expect(nameInput(panel)?.value).toBe("");
  expect(overwriteCheckbox(panel)?.checked).toBe(false);
  expect(panel.querySelector('label:has([data-control="map-save-name"])')?.textContent).toContain("名前");
  expect(panel.querySelector('label:has([data-control="map-save-overwrite"])')?.textContent).toContain("上書きする");
});

test("自己位置推定・停止中・保存済みのときは名前の欄を出さない", async () => {
  const saved = { ...idleSaveMap, state: "succeeded", message: "saved", saved_directory: "/data/maps/course" };
  for (const service of [runningLocalization, { ...runningMapping, running: false, mode: null }, { ...runningMapping, save_map: saved }]) {
    const { panel } = mount({ services: () => [service] });
    await vi.waitFor(() => { expect(stopButton(panel)).not.toBeNull(); });
    expect(nameInput(panel)).toBeNull();
    for (const cleanUp of cleanUps) cleanUp();
    cleanUps = [];
  }
});

test("名前を入れて止めると、確認に保存先を出し、名前つきで save_map を送る", async () => {
  const { panel, fetchMock } = mount({ services: () => [runningMapping] });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  typeName(panel, "course_A");
  stopButton(panel)?.click();
  expect(dialogText()).toContain("data/maps/course_A/");
  expect(dialogText()).not.toContain("data/map を上書き");
  confirmDialog();
  await vi.waitFor(() => { expect(posts(fetchMock)).toHaveLength(1); });
  const [url, init] = posts(fetchMock)[0] ?? ["", {}];
  expect(url).toBe("/api/services/localization/save_map");
  expect(init.body).toBe(JSON.stringify({ name: "course_A", overwrite: false }));
  expect(init.headers).toEqual({ "X-Requested-With": "tsukuchalle-viewer", "Content-Type": "application/json" });
});

test("名前が空なら日時の名前で別に保存する旨を出し、空の名前で送る", async () => {
  const { panel, fetchMock } = mount({ services: () => [runningMapping] });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  stopButton(panel)?.click();
  expect(dialogText()).toContain("data/maps/map-<日時>/");
  confirmDialog();
  await vi.waitFor(() => { expect(posts(fetchMock)).toHaveLength(1); });
  expect(posts(fetchMock)[0]?.[1].body).toBe(JSON.stringify({ name: "", overwrite: false }));
});

test("「上書きする」を選ぶと名前の欄は使えなくなり、確認に退避の旨を出し、名前なしの上書きで送る", async () => {
  const { panel, fetchMock } = mount({ services: () => [runningMapping] });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  typeName(panel, "course");
  const checkbox = overwriteCheckbox(panel);
  if (!checkbox) throw new Error("上書きの欄が無い");
  checkbox.checked = true;
  checkbox.dispatchEvent(new Event("change"));
  expect(nameInput(panel)?.disabled).toBe(true);
  stopButton(panel)?.click();
  expect(dialogText()).toContain("data/map を上書き");
  expect(dialogText()).toContain("-replaced");
  confirmDialog();
  await vi.waitFor(() => { expect(posts(fetchMock)).toHaveLength(1); });
  expect(posts(fetchMock)[0]?.[1].body).toBe(JSON.stringify({ name: "", overwrite: true }));
});

test("使えない名前のときは確認を出さず、理由を出して何も送らない", async () => {
  const { panel, fetchMock } = mount({ services: () => [runningMapping] });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  typeName(panel, "my map");
  stopButton(panel)?.click();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(statusText(panel)).toContain("英数字");
  expect(posts(fetchMock)).toHaveLength(0);
});

test("同じ名前の地図があって保存を始められない（409）ときは、その理由を出し、停止を送らない", async () => {
  const taken = "a saved map named course already exists: choose another name";
  const { panel, fetchMock } = mount({
    services: () => [runningMapping],
    respond: (url, init) => (init.method === "POST" && url.endsWith("/save_map") ? { ok: false, status: 409, body: { error: taken } } : undefined),
  });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  typeName(panel, "course");
  stopButton(panel)?.click();
  confirmDialog();
  await vi.waitFor(() => { expect(statusText(panel)).toContain(taken); });
  expect(statusText(panel)).toContain("停止はしていません");
  expect(posts(fetchMock).map(([url]) => url)).toEqual(["/api/services/localization/save_map"]);
});

test("保存を始められず、理由を読めないときは HTTP の番号を出す", async () => {
  const { panel } = mount({
    services: () => [runningMapping],
    respond: (url, init) => (init.method === "POST" && url.endsWith("/save_map") ? { ok: false, status: 502, body: "not json object" } : undefined),
  });
  await vi.waitFor(() => { expect(nameInput(panel)).not.toBeNull(); });
  stopButton(panel)?.click();
  confirmDialog();
  await vi.waitFor(() => { expect(statusText(panel)).toContain("地図の保存を始められません: HTTP 502"); });
});

test("入れた名前と選択は、状態が変わって描き直しても残る", async () => {
  vi.useFakeTimers();
  let elapsedSeconds = 0;
  const { panel } = mount({ services: () => [{ ...runningMapping, started_at: `2026-12-04T00:00:0${String(elapsedSeconds)}Z` }] });
  await vi.advanceTimersByTimeAsync(100);
  typeName(panel, "course");
  elapsedSeconds = 1;
  await vi.advanceTimersByTimeAsync(2100);
  expect(panel.textContent).toContain("00:00:01");
  expect(nameInput(panel)?.value).toBe("course");
});

test("保存に失敗したときの確認で、ループなしで止めると名前と上書きは使われない旨を出す", async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  const failed = { state: "failed", message: "a saved map named course already exists", loop_closures: null, elapsed_seconds: 1, saved_directory: null };
  const { panel } = mount({ services: () => [{ ...runningMapping, save_map: Date.now() - startedAt < 2000 ? idleSaveMap : failed }] });
  await vi.advanceTimersByTimeAsync(100);
  typeName(panel, "course");
  stopButton(panel)?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2100);
  expect(dialogText()).toContain("地図の保存に失敗");
  expect(dialogText()).toContain("名前と「上書きする」は使われず");
});

test("止めたあとは名前の欄を空に戻す", async () => {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let isRunning = true;
  const saved = { state: "succeeded", message: "saved; loop closures: 2", loop_closures: "2", elapsed_seconds: 3, saved_directory: "/data/maps/course" };
  const { panel, fetchMock } = mount({
    services: () => [isRunning ? { ...runningMapping, save_map: Date.now() - startedAt < 2000 ? idleSaveMap : saved } : { ...runningMapping, running: true }],
    respond: (url, init) => {
      if (init.method === "POST" && url.endsWith("/stop")) isRunning = false;
      return undefined;
    },
  });
  await vi.advanceTimersByTimeAsync(100);
  typeName(panel, "course");
  stopButton(panel)?.click();
  confirmDialog();
  await vi.advanceTimersByTimeAsync(2200);
  expect(posts(fetchMock).map(([url]) => url)).toEqual(["/api/services/localization/save_map", "/api/services/localization/stop"]);
  expect(statusText(panel)).toContain("保存先: /data/maps/course");
  expect(nameInput(panel)?.value).toBe("");
});

// --- 保存した地図の一覧と「この地図を使う」 ---

function loadButton(panel: HTMLElement) {
  return panel.querySelector<HTMLButtonElement>('[data-control="saved-maps-load"]');
}

function useButtons(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLButtonElement>('[data-control="use-map"]')];
}

function savedMapsStatus(panel: HTMLElement): string {
  return panel.querySelector('[data-control="saved-maps-status"]')?.textContent ?? "";
}

async function loadList(panel: HTMLElement) {
  await vi.waitFor(() => { expect(stopButton(panel)).not.toBeNull(); });
  loadButton(panel)?.click();
  await vi.waitFor(() => { expect(useButtons(panel).length).toBeGreaterThan(0); });
}

test("一覧は押したときだけ読み、名前・退避した地図・欠けたファイルを出す。読むのに書き込みの許可は要らない", async () => {
  const { panel, fetchMock } = mount({ services: () => [runningLocalization], isGateEnabled: false });
  await vi.waitFor(() => { expect(loadButton(panel)).not.toBeNull(); });
  expect((fetchMock.mock.calls as [string][]).some(([url]) => url === "/api/services/maps")).toBe(false);
  expect(loadButton(panel)?.disabled).toBe(false);
  await loadList(panel);
  expect(fetchMock).toHaveBeenCalledWith("/api/services/maps", { headers: { "X-Requested-With": "tsukuchalle-viewer" }, cache: "no-store" });
  const items = [...panel.querySelectorAll('[data-control="saved-map"]')].map((item) => item.textContent);
  expect(items).toHaveLength(3);
  expect(items[0]).toContain("course");
  expect(items[1]).toContain("退避した地図");
  expect(items[2]).toContain("map.pcd がありません");
});

test("書き込みのスイッチが切れている・map.pcd が無いときは「この地図を使う」を押せない", async () => {
  const { panel, gate } = mount({ services: () => [runningLocalization], isGateEnabled: false });
  await loadList(panel);
  expect(useButtons(panel).map((button) => button.disabled)).toEqual([true, true, true]);
  gate.enable();
  expect(useButtons(panel).map((button) => button.disabled)).toEqual([false, false, true]);
});

test("地図作成中は「この地図を使う」を押せず、理由を出す", async () => {
  const { panel } = mount({ services: () => [runningMapping] });
  await loadList(panel);
  expect(useButtons(panel).every((button) => button.disabled)).toBe(true);
  expect(panel.querySelector('[data-control="use-map-unavailable"]')?.textContent).toContain("地図作成中は使えません");
});

test("「この地図を使う」は確認を経て名前だけを送り、結果を出して一覧を読み直す", async () => {
  const { panel, fetchMock } = mount({
    services: () => [runningLocalization],
    respond: (url, init) => init.method === "POST" && url.endsWith("/use_map")
      ? { ok: true, status: 200, body: { ok: true, message: "using the saved map course: reloaded", replaced_directory: "/data/maps/map-20261204-0900-replaced" } }
      : undefined,
  });
  await loadList(panel);
  const readsBefore = (fetchMock.mock.calls as [string][]).filter(([url]) => url === "/api/services/maps").length;
  useButtons(panel)[0]?.click();
  expect(dialogText()).toContain("data/maps/course/");
  expect(dialogText()).toContain("-replaced");
  expect(dialogText()).toContain("初期位置");
  expect(document.querySelector(".confirm-warning")?.textContent).toContain("走行中");
  expect(posts(fetchMock)).toHaveLength(0);
  confirmDialog();
  await vi.waitFor(() => { expect(posts(fetchMock)).toHaveLength(1); });
  const [url, init] = posts(fetchMock)[0] ?? ["", {}];
  expect(url).toBe("/api/services/localization/use_map");
  expect(init.body).toBe(JSON.stringify({ name: "course" }));
  expect(init.headers).toEqual({ "X-Requested-With": "tsukuchalle-viewer", "Content-Type": "application/json" });
  await vi.waitFor(() => { expect(savedMapsStatus(panel)).toContain("using the saved map course"); });
  expect(savedMapsStatus(panel)).toContain("/data/maps/map-20261204-0900-replaced");
  expect(savedMapsStatus(panel)).toContain("初期位置");
  await vi.waitFor(() => { expect((fetchMock.mock.calls as [string][]).filter(([path]) => path === "/api/services/maps").length).toBe(readsBefore + 1); });
});

test("確認で取り消すと何も送らない", async () => {
  const { panel, fetchMock } = mount({ services: () => [runningLocalization] });
  await loadList(panel);
  useButtons(panel)[0]?.click();
  document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  expect(posts(fetchMock)).toHaveLength(0);
});

test("確認の間にスイッチを切ったら送らない", async () => {
  const { panel, fetchMock, gate } = mount({ services: () => [runningLocalization] });
  await loadList(panel);
  useButtons(panel)[0]?.click();
  gate.disable();
  confirmDialog();
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  expect(posts(fetchMock)).toHaveLength(0);
  expect(savedMapsStatus(panel)).toContain("書き込みが無効");
});

test("断られた（409・502）ときは理由を出す", async () => {
  for (const [status, error] of [[409, "no saved map named course in /data/maps"], [502, "no response within 120 s"]] as const) {
    const { panel } = mount({
      services: () => [runningLocalization],
      respond: (url, init) => init.method === "POST" && url.endsWith("/use_map") ? { ok: false, status, body: { error } } : undefined,
    });
    await loadList(panel);
    useButtons(panel)[0]?.click();
    confirmDialog();
    await vi.waitFor(() => { expect(savedMapsStatus(panel)).toContain(error); });
    expect(savedMapsStatus(panel)).toContain("使えませんでした");
    for (const cleanUp of cleanUps) cleanUp();
    cleanUps = [];
  }
});

test("一覧を読めない・形が違うときはその旨を出す", async () => {
  for (const response of [{ ok: false, status: 409, body: { error: "the saved maps directory (data/maps) was not found" } }, { ok: true, status: 200, body: [runningLocalization] }]) {
    const { panel } = mount({ services: () => [runningLocalization], respond: (url) => url === "/api/services/maps" ? response : undefined });
    await vi.waitFor(() => { expect(loadButton(panel)).not.toBeNull(); });
    loadButton(panel)?.click();
    await vi.waitFor(() => { expect(savedMapsStatus(panel)).toContain("読めません"); });
    if (!response.ok) expect(savedMapsStatus(panel)).toContain("data/maps");
    for (const cleanUp of cleanUps) cleanUp();
    cleanUps = [];
  }
});

test("一覧が空のときはその旨を出す", async () => {
  const { panel } = mount({ services: () => [runningLocalization], respond: (url) => url === "/api/services/maps" ? { ok: true, status: 200, body: { maps: [] } } : undefined });
  await vi.waitFor(() => { expect(loadButton(panel)).not.toBeNull(); });
  loadButton(panel)?.click();
  await vi.waitFor(() => { expect(savedMapsStatus(panel)).toContain("保存した地図はありません"); });
});
