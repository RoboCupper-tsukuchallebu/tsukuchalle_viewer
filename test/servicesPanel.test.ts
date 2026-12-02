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
  await vi.waitFor(() => { expect(panel.querySelector("button")).not.toBeNull(); });
  expect(panel.querySelector("button")?.disabled).toBe(true);
  gate.enable();
  panel.querySelector("button")?.click();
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
  expect(panel.querySelector('[data-control="map-overwrite-notice"]')).toBeNull();
  cleanUp();
});

test("選んだモードと設定を確認画面に出し、識別子だけを JSON で送る", async () => {
  const { panel, fetchMock, gate, cleanUp } = mountWithServices([stoppedLocalization]);
  await vi.waitFor(() => { expect(panel.querySelector("select")).not.toBeNull(); });
  gate.enable();
  chooseOption(panel, "モード", "mapping");
  chooseOption(panel, "設定", "indoor");
  expect(panel.querySelector('[data-control="map-overwrite-notice"]')?.textContent).toContain("data/map");
  panel.querySelector("button")?.click();
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("地図作成");
  expect(dialog?.textContent).toContain("localization_indoor.yaml");
  expect(dialog?.textContent).toContain("止めると data/map の地図が上書きされます。");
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
  panel.querySelector("button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("data/map");
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(startRequestBodies(fetchMock)).toHaveLength(1); });
  expect(startRequestBodies(fetchMock)[0]?.[1].body).toBe(JSON.stringify({ mode: "localization", params: "outdoor_nognss" }));
  cleanUp();
});

test("動いている localization のモードと設定を表示し、選択欄は出さず、止めるときも上書きの旨を出す", async () => {
  const running = { ...stoppedLocalization, running: true, started_at: "2026-12-02T00:00:00Z", image_tag: "example", mode: "mapping", params: "indoor" };
  const { panel, fetchMock, gate, cleanUp } = mountWithServices([running]);
  await vi.waitFor(() => { expect(panel.querySelector("button")).not.toBeNull(); });
  expect(panel.textContent).toContain("モード: 地図作成");
  expect(panel.textContent).toContain("設定: 室内");
  expect(panel.querySelector("select")).toBeNull();
  expect(panel.querySelector('[data-control="map-overwrite-notice"]')).not.toBeNull();
  gate.enable();
  panel.querySelector("button")?.click();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("止めると data/map の地図が上書きされます。");
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.waitFor(() => { expect(fetchMock).toHaveBeenCalledWith("/api/services/localization/stop", { method: "POST", headers: { "X-Requested-With": "tsukuchalle-viewer" } }); });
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
  await vi.waitFor(() => { expect(panel.querySelector("button")).not.toBeNull(); });
  gate.enable();
  panel.querySelector("button")?.click();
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
  panel.querySelector("button")?.click();
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
  await vi.advanceTimersByTimeAsync(100);
  expect(panel.querySelector("button")?.disabled).toBe(false);
  cleanUp(); vi.useRealTimers();
});
