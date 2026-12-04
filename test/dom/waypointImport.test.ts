// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { MissionClient } from "../../src/control/missionClient.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { mountPanel } from "../../src/panels/waypoints/index.ts";
import { bindClientToTopicStore } from "../../src/store/channelBinding.ts";
import { DiagnosticsStore } from "../../src/store/diagnosticsStore.ts";
import { TopicStore } from "../../src/store/topicStore.ts";
import { waypointStore } from "../../src/store/waypointStore.ts";

function createContext(): PanelContext {
  const connections = createViewerConnections({ viewingUrl: "ws://viewer.example/ws", writingUrl: "ws://viewer.example/ws-control", isViewingUrlOverridden: false });
  const topicStore = new TopicStore();
  return { connections, topicStore, diagnosticsStore: new DiagnosticsStore(), channelBinding: bindClientToTopicStore(connections.viewing, topicStore), writeGate: new WriteGate() };
}

const validYaml = "frame_id: map\nrecorded_with: gamepad\nwaypoints:\n- {x: 1, y: 2, yaw: 0.2, position_std_m: 0.05}\n- {x: 3, y: 4, arrival_radius_m: 0.5, arrival_action: wait, wait_s: 5}\n";
const importedPoints = [{ x: 1, y: 2, arrival_radius_m: 0 }, { x: 3, y: 4, arrival_radius_m: 0.5, arrival_action: 2, wait_s: 5 }];
const existingPoints = [{ x: 9, y: 9, arrival_radius_m: 0 }, { x: 8, y: 8, arrival_radius_m: 0 }, { x: 7, y: 7, arrival_radius_m: 0 }];

let container: HTMLElement;
let dispose: (() => void) | undefined;
let sendGoal: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  waypointStore.replaceAll([]);
  sendGoal = vi.spyOn(MissionClient.prototype, "sendGoal");
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  waypointStore.replaceAll([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- 呼ぶ側が要素の型を指定する
const find = <Element extends HTMLElement>(selector: string): Element => {
  const element = container.querySelector<Element>(selector);
  if (!element) throw new Error(`${selector} がありません`);
  return element;
};
const message = () => find('[data-role="waypoint-import-message"]').textContent;
const confirmDialog = () => document.querySelector('[role="dialog"]');
const clickDialog = (role: "confirm" | "cancel") => { document.querySelector<HTMLButtonElement>(`[data-role="${role}"]`)?.click(); };

async function chooseFile(text: string, name = "route.yaml"): Promise<void> {
  const input = find<HTMLInputElement>('[data-role="waypoint-file-input"]');
  Object.defineProperty(input, "files", { value: [new File([text], name)], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => { expect(message()).not.toBe(""); });
}

describe("ブラウザのファイルから読み込む", () => {
  it("一覧が空なら、確認なしで置き換える。知らない欄は読み飛ばし、行動の欄は保つ。送信はしない", async () => {
    dispose = mountPanel(container, createContext());

    await chooseFile(validYaml);

    expect(waypointStore.get()).toEqual(importedPoints);
    expect(confirmDialog()).toBeNull();
    expect(message()).toContain("2 点");
    expect(message()).toContain("送信はしていません");
    expect(sendGoal).not.toHaveBeenCalled();
  });

  it("一覧に点があれば、置き換える前に確認する。取り消せば一覧は変わらない", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    expect(confirmDialog()?.textContent).toContain("3 点");
    expect(confirmDialog()?.textContent).toContain("2 点");
    expect(confirmDialog()?.textContent).toContain("追記ではありません");
    expect(waypointStore.get()).toEqual(existingPoints);
    clickDialog("cancel");
    await vi.waitFor(() => { expect(message()).toContain("取り消しました"); });
    await pending;

    expect(waypointStore.get()).toEqual(existingPoints);
  });

  it("確認して置き換える（追記ではない）", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    clickDialog("confirm");
    await pending;

    expect(waypointStore.get()).toEqual(importedPoints);
    expect(sendGoal).not.toHaveBeenCalled();
  });

  it("確認している間に一覧が変わったときは、確認した内容と違うので取り込まない", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    waypointStore.add(0, 0);
    clickDialog("confirm");
    await vi.waitFor(() => { expect(message()).toContain("取り込みませんでした"); });
    await pending;

    expect(waypointStore.get()).toHaveLength(4);
  });

  it("検査に通らないファイルは、取り込まず、理由を出す（確認も出さない）", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);

    await chooseFile("frame_id: odom\nwaypoints:\n- {x: 1, y: 2}\n");

    expect(message()).toContain("frame_id は map のみ対応");
    expect(message()).toContain("取り込めません");
    expect(confirmDialog()).toBeNull();
    expect(waypointStore.get()).toEqual(existingPoints);
  });

  it("0 点・数値でない・YAML でないファイルも取り込まない", async () => {
    dispose = mountPanel(container, createContext());
    for (const [text, reason] of [["waypoints: []\n", "1 点以上"], ["waypoints:\n- {x: a, y: 1}\n", "数値"], ["a: [", "YAML として読めません"]] as const) {
      await chooseFile(text);
      expect(message(), text).toContain(reason);
      expect(waypointStore.get()).toEqual([]);
      find<HTMLElement>('[data-role="waypoint-import-message"]').textContent = "";
    }
  });

  it("向き合わせの点（止まる行動との組み合わせ）は読めて、送れないとは添えない", async () => {
    dispose = mountPanel(container, createContext());

    await chooseFile("waypoints:\n- {x: 1, y: 2, arrival_action: stop, align_heading: true, heading_rad: 1.5}\n");

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0, arrival_action: 1, align_heading: true, heading_rad: 1.5 }]);
    expect(message()).toContain("取り込みました");
    expect(message()).not.toContain("送れません");
  });

  it("lightnav がまだ受け付けない点（profile）は読めるが、送れないことを添える", async () => {
    dispose = mountPanel(container, createContext());

    await chooseFile("waypoints:\n- {x: 1, y: 2, profile: narrow}\n");

    expect(waypointStore.get()).toEqual([{ x: 1, y: 2, arrival_radius_m: 0, profile: "narrow" }]);
    expect(message()).toContain("送れません");
    expect(message()).toContain("profile");
  });
});

describe("ロボットの data/waypoints から読み込む", () => {
  function stubRobot(files: readonly string[], texts: Record<string, string>) {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/services/waypoints") {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ files: files.map((name) => ({ name, size_bytes: texts[name]?.length ?? 0, modified_at: "2026-12-03T10:00:00Z" })) }) });
      }
      const name = decodeURIComponent(url.replace("/api/services/waypoints/", ""));
      const text = texts[name];
      return Promise.resolve(text === undefined
        ? { ok: false, status: 409, json: () => Promise.resolve({ error: `${name} was not found` }) }
        : { ok: true, status: 200, json: () => Promise.resolve({ name, size_bytes: text.length, text }) });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("一覧を読み込み、選んだファイルを同じ検査で取り込む（GET だけ）", async () => {
    const fetchMock = stubRobot(["gamepad_20261203_110000.yaml", "gamepad_20261203_100000.yaml"], { "gamepad_20261203_100000.yaml": validYaml });
    dispose = mountPanel(container, createContext());

    find<HTMLButtonElement>('[data-role="robot-list-refresh"]').click();
    await vi.waitFor(() => { expect(find<HTMLSelectElement>('[data-role="robot-file-select"]').options.length).toBe(2); });
    const select = find<HTMLSelectElement>('[data-role="robot-file-select"]');
    select.value = "gamepad_20261203_100000.yaml";
    find<HTMLButtonElement>('[data-role="robot-import"]').click();
    await vi.waitFor(() => { expect(waypointStore.get()).toEqual(importedPoints); });

    expect(fetchMock.mock.calls.map((call: unknown[]) => [call[0], (call[1] as { method?: string } | undefined)?.method])).toEqual([
      ["/api/services/waypoints", undefined], ["/api/services/waypoints/gamepad_20261203_100000.yaml", undefined],
    ]);
    expect(sendGoal).not.toHaveBeenCalled();
  });

  it("一覧が空なら、そのことを出して取り込めない", async () => {
    stubRobot([], {});
    dispose = mountPanel(container, createContext());

    find<HTMLButtonElement>('[data-role="robot-list-refresh"]').click();
    await vi.waitFor(() => { expect(message()).toContain("ありません"); });

    expect(find<HTMLButtonElement>('[data-role="robot-import"]').disabled).toBe(true);
  });

  it("ロボットのファイルが検査に通らなければ、取り込まず理由を出す。置き換え前の確認も同じ", async () => {
    stubRobot(["bad.yaml", "ok.yaml"], { "bad.yaml": "frame_id: odom\nwaypoints:\n- {x: 1, y: 2}\n", "ok.yaml": validYaml });
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    find<HTMLButtonElement>('[data-role="robot-list-refresh"]').click();
    await vi.waitFor(() => { expect(find<HTMLSelectElement>('[data-role="robot-file-select"]').options.length).toBe(2); });

    find<HTMLSelectElement>('[data-role="robot-file-select"]').value = "bad.yaml";
    find<HTMLButtonElement>('[data-role="robot-import"]').click();
    await vi.waitFor(() => { expect(message()).toContain("bad.yaml"); });
    expect(message()).toContain("frame_id は map のみ対応");
    expect(waypointStore.get()).toEqual(existingPoints);

    find<HTMLSelectElement>('[data-role="robot-file-select"]').value = "ok.yaml";
    find<HTMLButtonElement>('[data-role="robot-import"]').click();
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    clickDialog("confirm");
    await vi.waitFor(() => { expect(waypointStore.get()).toEqual(importedPoints); });
  });

  it("一覧や中身を読めないときは、service-manager の理由を出し、一覧は変えない", async () => {
    stubRobot(["gone.yaml"], {});
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    find<HTMLButtonElement>('[data-role="robot-list-refresh"]').click();
    await vi.waitFor(() => { expect(find<HTMLSelectElement>('[data-role="robot-file-select"]').options.length).toBe(1); });

    find<HTMLSelectElement>('[data-role="robot-file-select"]').value = "gone.yaml";
    find<HTMLButtonElement>('[data-role="robot-import"]').click();
    await vi.waitFor(() => { expect(message()).toContain("gone.yaml was not found"); });

    expect(waypointStore.get()).toEqual(existingPoints);
  });
});

describe("読み込み方（置き換え・後ろに足す・前に足す。Issue #45）", () => {
  const chooseMode = (mode: "replace" | "append" | "prepend") => {
    const select = find<HTMLSelectElement>('[data-role="import-mode"]');
    select.value = mode;
    select.dispatchEvent(new Event("change"));
  };

  it("既定は置き換え", () => {
    dispose = mountPanel(container, createContext());

    expect(find<HTMLSelectElement>('[data-role="import-mode"]').value).toBe("replace");
  });

  it("後ろに足す: 確認画面に合計とつなぎ目の距離を出し、承認すると今の点の後ろに足す。行動・番号の順は保ち、送信はしない", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseMode("append");

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    const dialogText = confirmDialog()?.textContent ?? "";
    expect(dialogText).toContain("後ろに");
    expect(dialogText).toContain("合わせて 5 点");
    expect(dialogText).toContain(`3 番目と 4 番目の距離: ${Math.hypot(6, 5).toFixed(2)} m`);
    expect(dialogText).toMatch(/つなぎ目.*離れています/);
    clickDialog("confirm");
    await pending;

    expect(waypointStore.get()).toEqual([...existingPoints, ...importedPoints]);
    expect(message()).toContain("後ろに足す");
    expect(sendGoal).not.toHaveBeenCalled();
  });

  const chooseStart = (index: number) => {
    const select = find<HTMLSelectElement>('[data-role="start-waypoint"]');
    select.value = String(index);
    select.dispatchEvent(new Event("change"));
  };

  it("前に足す（走り始める点を選んでいた）: 承認すると先頭に足し、走り始める点は同じ点を指すようにずれる（規則 A）", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseStart(1);
    chooseMode("prepend");

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    expect(confirmDialog()?.textContent).toContain("走り始める点: 2 番目 → 4 番目（選んだ点と同じ点）");
    clickDialog("confirm");
    await pending;

    expect(waypointStore.get()).toEqual([...importedPoints, ...existingPoints]);
    expect(waypointStore.startIndex()).toBe(3);
    expect(waypointStore.isStartChosen()).toBe(true);
    expect(find<HTMLSelectElement>('[data-role="start-waypoint"]').value).toBe("3");
    expect(sendGoal).not.toHaveBeenCalled();
  });

  it("前に足す（走り始める点を選んでいない）: 走り始める点は自動のまま（規則 A・決定 4）", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseMode("prepend");

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    expect(confirmDialog()?.textContent).toContain("走り始める点: 自動（選んでいないので");
    clickDialog("confirm");
    await pending;

    expect(waypointStore.get()).toEqual([...importedPoints, ...existingPoints]);
    expect(waypointStore.startIndex()).toBe(0);
    expect(waypointStore.isStartChosen()).toBe(false);
  });

  it("確認している間に走り始める点だけが変わったときも、確認した内容と違うので取り込まない", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseMode("prepend");

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    chooseStart(2);
    clickDialog("confirm");
    await pending;

    expect(message()).toContain("確認している間に一覧が変わったため、取り込みませんでした。");
    expect(waypointStore.get()).toEqual(existingPoints);
    expect(waypointStore.startIndex()).toBe(2);
  });

  it("足すときも、取り消せば一覧は変わらない", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseMode("append");

    const pending = chooseFile(validYaml);
    await vi.waitFor(() => { expect(confirmDialog()).not.toBeNull(); });
    clickDialog("cancel");
    await pending;

    expect(waypointStore.get()).toEqual(existingPoints);
  });

  it("足すときも、検査に通らないファイルは取り込まない", async () => {
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseMode("append");

    await chooseFile("frame_id: odom\nwaypoints:\n- {x: 1, y: 2}\n");

    expect(confirmDialog()).toBeNull();
    expect(waypointStore.get()).toEqual(existingPoints);
  });

  it("ロボットの data/waypoints からも、後ろに足せる", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => Promise.resolve(url === "/api/services/waypoints"
      ? { ok: true, status: 200, json: () => Promise.resolve({ files: [{ name: "gamepad_a.yaml", size_bytes: validYaml.length, modified_at: "2026-12-03T10:00:00Z" }] }) }
      : { ok: true, status: 200, json: () => Promise.resolve({ name: "gamepad_a.yaml", size_bytes: validYaml.length, text: validYaml }) })));
    dispose = mountPanel(container, createContext());
    waypointStore.replaceAll(existingPoints);
    chooseMode("append");

    find<HTMLButtonElement>('[data-role="robot-list-refresh"]').click();
    await vi.waitFor(() => { expect(find<HTMLSelectElement>('[data-role="robot-file-select"]').options.length).toBe(1); });
    find<HTMLSelectElement>('[data-role="robot-file-select"]').value = "gamepad_a.yaml";
    find<HTMLButtonElement>('[data-role="robot-import"]').click();
    await vi.waitFor(() => { expect(confirmDialog(), message()).not.toBeNull(); });
    clickDialog("confirm");

    await vi.waitFor(() => { expect(waypointStore.get()).toEqual([...existingPoints, ...importedPoints]); });
  });
});
