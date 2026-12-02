// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// ノードの状態を読む間隔と上限を短くする（実際は 3 秒・90 秒）。
vi.mock("../../src/config.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../src/config.ts")>()), navLifecyclePollIntervalMs: 5, navLifecycleTimeoutMs: 120 }));

import { actionRoot } from "../../src/control/missionClient.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountNavConfigSection } from "../../src/panels/parameters/navConfigSection.ts";

const sha256 = "c".repeat(64);
const newSha256 = "d".repeat(64);
const initialConfig = {
  sha256, writable: true, unreadable: [],
  values: { controller_node: { v_max: 0.3, w_max: 0.4, v_avoid: null }, obstacle_monitor: { stop_zone_x_m: 0.3, inflation_radius_m: 0.3 } },
  sources: { controller_node: { v_max: "robot.yaml", w_max: "robot.local.yaml", v_avoid: null }, obstacle_monitor: { stop_zone_x_m: "robot.yaml", inflation_radius_m: "robot.yaml" } },
};
const allActive = { nodes: { controller_node: "active", safety_gate_node: "active" }, all_active: true };
const notActive = { nodes: { controller_node: "active", safety_gate_node: "inactive", planner_node: null }, all_active: false };
const savedDiff = "--- robot.yaml\n+++ robot.yaml (viewer)\n@@ -1 +1 @@\n-    v_max: 0.3\n+    v_max: 0.50\n";

type Call = { url: string; method: string; body: string | undefined };

type SetUpOptions = { hasWritingConnection?: boolean; saveStatus?: number; restartStatus?: number; lifecycle?: unknown };

function setUp(options: SetUpOptions = {}) {
  const calls: Call[] = [];
  const fetchMock = vi.fn().mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    if (url === "/api/services/nav/config" && init?.method === "POST") {
      const status = options.saveStatus ?? 200;
      return Promise.resolve({
        ok: status === 200, status,
        json: () => Promise.resolve(status === 200
          ? { ok: true, backup: "robot.local.yaml.bak-20261202T000000Z-viewer", is_created: false, sha256: newSha256, diff: savedDiff, changes: [{ node: "controller_node", name: "v_max", before: 0.3, after: 0.5 }] }
          : { error: "robot.yaml or robot.local.yaml changed after it was read: read it again" }),
      });
    }
    if (url === "/api/services/nav/config") {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(initialConfig) });
    }
    if (url === "/api/services/nav/lifecycle") {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(options.lifecycle ?? allActive) });
    }
    if (url === "/api/services/nav/restart" && options.restartStatus !== undefined && options.restartStatus !== 200) {
      return Promise.resolve({ ok: false, status: options.restartStatus, json: () => Promise.resolve({ error: "a mission is running (FOLLOWING): stop it first, nav was not restarted" }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
  });
  vi.stubGlobal("fetch", fetchMock);
  const gate = new WriteGate();
  const clock = { nowMs: 1_000_000 };
  const topicStore = new TopicStore(() => clock.nowMs);
  const container = document.createElement("div");
  document.body.append(container);
  const connections = { writing: options.hasWritingConnection === false ? null : {} };
  const dispose = mountNavConfigSection(container, { writeGate: gate, connections, topicStore } as unknown as PanelContext);
  return { container, gate, calls, dispose, topicStore, clock };
}

function element(container: HTMLElement, selector: string): HTMLElement;
function element(container: HTMLElement, selector: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(selector);
  if (found === null) {
    throw new Error(`要素が無い: ${selector}`);
  }
  return found;
}
const buttonOf = (container: HTMLElement, selector: string): HTMLButtonElement => element(container, selector) as HTMLButtonElement;
const inputOf = (container: HTMLElement, selector: string): HTMLInputElement => element(container, selector) as HTMLInputElement;
const dialogText = (): string => document.querySelector('[role="dialog"]')?.textContent ?? "";
const clickConfirm = (): void => {
  document.querySelector<HTMLButtonElement>('[data-role="confirm"]')?.click();
};
const clickCancel = (): void => {
  document.querySelector<HTMLButtonElement>('[data-role="cancel"]')?.click();
};

function typeInto(container: HTMLElement, shortName: string, text: string): void {
  const input = inputOf(container, `[data-nav-config="${shortName}-input"]`);
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("設定ファイルへの保存", () => {
  test("開くと設定ファイルを読み、ファイルの値を表示して入力欄に入れる。ファイルに無い項目は空欄", async () => {
    const { container, dispose, calls } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toBe("設定ファイルの値: 0.30 m/s（robot.yaml）"); });
    expect(element(container, '[data-nav-config="w_max-file"]').textContent).toBe("設定ファイルの値: 0.40 rad/s（robot.local.yaml で上書き）");
    expect(inputOf(container, '[data-nav-config="v_max-input"]').value).toBe("0.30");
    expect(element(container, '[data-nav-config="v_avoid-file"]').textContent).toContain("書かれていません");
    expect(inputOf(container, '[data-nav-config="v_avoid-input"]').value).toBe("");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
    dispose();
  });

  test("書き込みのスイッチが無効の間は、保存も nav の起動し直しも押せず、理由を出す。有効にすると保存は入力があれば押せる", async () => {
    const { container, gate, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    expect(buttonOf(container, '[data-nav-config="save"]').disabled).toBe(true);
    expect(element(container, '[data-nav-config="reason"]').textContent).toBe("書き込みのスイッチが無効です");
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(true);
    gate.enable();
    expect(element(container, '[data-nav-config="reason"]').textContent).toBe("入力が今効いている値と同じです");
    typeInto(container, "v_max", "0.5");
    expect(buttonOf(container, '[data-nav-config="save"]').disabled).toBe(false);
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(false);
    gate.disable();
    expect(buttonOf(container, '[data-nav-config="save"]').disabled).toBe(true);
    dispose();
  });

  test("保存は、変更前 → 変更後の確認の画面を出し、取り消せば何も送らず、確認すれば差分を表示する", async () => {
    const { container, gate, calls, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    typeInto(container, "v_max", "0.5");
    typeInto(container, "inflation_radius_m", "0.1");

    buttonOf(container, '[data-nav-config="save"]').click();
    expect(dialogText()).toContain("経路をたどるときの最大の速さ: 0.30 m/s → 0.50 m/s");
    expect(dialogText()).toContain("障害物を膨らませる幅: 0.30 m → 0.10 m");
    expect(dialogText()).toContain("実行時には小さくできない値");
    expect(dialogText()).toContain("起動し直すとロボットは止まります");
    expect(dialogText()).toContain("robot.local.yaml に書きます（robot.yaml は書きません）");
    clickCancel();
    await Promise.resolve();
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);

    buttonOf(container, '[data-nav-config="save"]').click();
    clickConfirm();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="diff"]').hidden).toBe(false); });
    const post = calls.find((call) => call.method === "POST");
    expect(JSON.parse(post?.body ?? "{}")).toEqual({
      base_sha256: sha256,
      changes: [{ node: "obstacle_monitor", name: "inflation_radius_m", value: 0.1 }, { node: "controller_node", name: "v_max", value: 0.5 }],
    });
    expect(element(container, '[data-nav-config="diff"]').textContent).toBe(savedDiff);
    expect(element(container, '[data-nav-config="result"]').textContent).toContain("robot.local.yaml.bak-20261202T000000Z-viewer");
    expect(element(container, '[data-nav-config="result"]').textContent).toContain("nav を起動し直すまで反映されません");
    expect(dialogText()).toBe("");
    dispose();
  });

  test("保存が拒まれたら（ファイルが変わっていた）、保存していないと理由を出し、入力は残す", async () => {
    const { container, gate, dispose } = setUp({ saveStatus: 409 });
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    typeInto(container, "v_max", "0.5");
    buttonOf(container, '[data-nav-config="save"]').click();
    clickConfirm();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="result"]').textContent).toContain("保存していません"); });
    expect(element(container, '[data-nav-config="result"]').textContent).toContain("changed after it was read");
    expect(inputOf(container, '[data-nav-config="v_max-input"]').value).toBe("0.5");
    expect(element(container, '[data-nav-config="diff"]').hidden).toBe(true);
    dispose();
  });

  test("確認の画面を開いている間にスイッチが無効になったら、送らない", async () => {
    const { container, gate, calls, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    typeInto(container, "v_max", "0.5");
    buttonOf(container, '[data-nav-config="save"]').click();
    gate.disable();
    clickConfirm();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    dispose();
  });

  test("範囲の外の入力は、保存できず、項目の下に理由を出す", async () => {
    const { container, gate, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    typeInto(container, "v_max", "0.9");
    expect(element(container, '[data-nav-config="v_max-error"]').textContent).toContain("範囲の外です");
    expect(element(container, '[data-nav-config="reason"]').textContent).toBe("入力に問題があります");
    expect(buttonOf(container, '[data-nav-config="save"]').disabled).toBe(true);
    dispose();
  });

  test("閲覧先を変えている（書き込み用の接続が無い）ときは、スイッチが有効でも使えない", async () => {
    const { container, gate, dispose } = setUp({ hasWritingConnection: false });
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    typeInto(container, "v_max", "0.5");
    expect(buttonOf(container, '[data-nav-config="save"]').disabled).toBe(true);
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(true);
    dispose();
  });
});

describe("mission の feedback で起動し直しを押せなくする", () => {
  const feedbackTopic = `${actionRoot}/feedback`;

  test.each(["FOLLOWING", "PLANNING", "PAUSED"])("feedback が新しくて %s なら、押せず、理由を出す", async (state) => {
    const { container, gate, topicStore, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(false);
    topicStore.put(feedbackTopic, { state }, 0n);
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(true);
    expect(element(container, '[data-nav-config="restart-reason"]').textContent).toContain(state === "PAUSED" ? "一時停止中" : `走行中です（${state}）`);
    dispose();
  });

  test("IDLE なら押せる。feedback が古くなったら（出なくなったら）押せるようになる", async () => {
    const { container, gate, topicStore, clock, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    topicStore.put(feedbackTopic, { state: "IDLE" }, 0n);
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(false);
    topicStore.put(feedbackTopic, { state: "FOLLOWING" }, 0n);
    expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(true);
    clock.nowMs += 6000;
    await vi.waitFor(() => { expect(buttonOf(container, '[data-nav-config="restart"]').disabled).toBe(false); }, { timeout: 3000 });
    dispose();
  });

  test("押せない間にクリックしても、確認の画面も送信も出ない（feedback が確認の画面の前に新しくなったとき）", async () => {
    const { container, gate, topicStore, calls, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    topicStore.put(feedbackTopic, { state: "FOLLOWING" }, 0n);
    buttonOf(container, '[data-nav-config="restart"]').click();
    expect(dialogText()).toBe("");
    expect(calls.some((call) => call.url === "/api/services/nav/restart")).toBe(false);
    dispose();
  });

  test("確認の画面を開いている間に mission が走り始めたら、送らない", async () => {
    const { container, gate, topicStore, calls, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    buttonOf(container, '[data-nav-config="restart"]').click();
    topicStore.put(feedbackTopic, { state: "FOLLOWING" }, 0n);
    clickConfirm();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.some((call) => call.url === "/api/services/nav/restart")).toBe(false);
    dispose();
  });
});

describe("nav を起動し直して反映", () => {
  test("ロボットが止まること・走行中は断られること・safety_gate を先に deactivate することを書いた確認の画面を出し、取り消せば送らない", async () => {
    const { container, gate, calls, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    buttonOf(container, '[data-nav-config="restart"]').click();
    expect(dialogText()).toContain("nav を起動し直すと、ロボットは止まります");
    expect(dialogText()).toContain("実行中の mission は切れます");
    expect(dialogText()).toContain("走行中・計画中・一時停止中");
    expect(dialogText()).toContain("safety_gate を deactivate");
    clickCancel();
    await Promise.resolve();
    expect(calls.some((call) => call.url === "/api/services/nav/restart")).toBe(false);
    dispose();
  });

  test("確認すると POST /services/nav/restart を送り、ノードがすべて active になったら、そう出す", async () => {
    const { container, gate, calls, dispose } = setUp();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    buttonOf(container, '[data-nav-config="restart"]').click();
    clickConfirm();
    await vi.waitFor(() => { expect(calls.some((call) => call.url === "/api/services/nav/restart" && call.method === "POST")).toBe(true); });
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="result"]').textContent).toContain("すべてのノードが active です"); });
    expect(element(container, '[data-nav-config="result"]').classList.contains("is-error")).toBe(false);
    expect(calls.some((call) => call.url === "/api/services/nav/lifecycle")).toBe(true);
    dispose();
  });

  test("compose が成功しても、ノードが active にならなければ、成功とは言わず、active でないノードを出す", async () => {
    const { container, gate, dispose } = setUp({ lifecycle: notActive });
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    buttonOf(container, '[data-nav-config="restart"]').click();
    clickConfirm();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="result"]').textContent).toContain("active になっていません"); });
    const text = element(container, '[data-nav-config="result"]').textContent;
    expect(text).toContain("safety_gate_node: inactive");
    expect(text).toContain("planner_node: 読めません");
    expect(text).not.toContain("controller_node: active");
    expect(element(container, '[data-nav-config="result"]').classList.contains("is-error")).toBe(true);
    dispose();
  });

  test("mission が走行中で 409 のときは、理由を出し、ノードの状態は待たない", async () => {
    const { container, gate, calls, dispose } = setUp({ restartStatus: 409 });
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="v_max-file"]').textContent).toContain("0.30"); });
    gate.enable();
    buttonOf(container, '[data-nav-config="restart"]').click();
    clickConfirm();
    await vi.waitFor(() => { expect(element(container, '[data-nav-config="result"]').textContent).toContain("a mission is running (FOLLOWING)"); });
    expect(element(container, '[data-nav-config="result"]').classList.contains("is-error")).toBe(true);
    expect(calls.some((call) => call.url === "/api/services/nav/lifecycle")).toBe(false);
    dispose();
  });
});
