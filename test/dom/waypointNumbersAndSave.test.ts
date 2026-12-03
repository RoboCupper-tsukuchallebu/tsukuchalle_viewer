// @vitest-environment happy-dom
import { Group, Sprite } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewerConnections } from "../../src/connection/connections.ts";
import { WriteGate } from "../../src/control/writeGate.ts";
import type { PanelContext } from "../../src/layout/panelContext.ts";
import { gamepadWaypointColor } from "../../src/panels/3d/gamepadWaypointLayer.ts";
import { attachOverlays } from "../../src/panels/3d/viewApi.ts";
import { waypointNumberColor } from "../../src/panels/waypoints/index.ts";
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

function numberSprites(group: Group): Sprite[] {
  const sprites: Sprite[] = [];
  group.traverse((object) => { if (object instanceof Sprite) sprites.push(object as Sprite); });
  return sprites;
}

let container: HTMLElement;
let dispose: (() => void) | undefined;
let sceneGroup: Group;
let detachOverlays: () => void;

function clearStore(): void {
  while (waypointStore.get().length > 0) waypointStore.remove(0);
}

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement("div");
  document.body.append(container);
  clearStore();
  sceneGroup = new Group();
  detachOverlays = attachOverlays(sceneGroup);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  detachOverlays();
  clearStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("3D の点の番号", () => {
  it("各点に 1 始まりの番号を、その点の位置の上に出す", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    waypointStore.add(3, 4);
    waypointStore.add(5, 6);

    const sprites = numberSprites(sceneGroup);

    expect(sprites.map((sprite) => sprite.name)).toEqual(["1", "2", "3"]);
    expect(sprites.map((sprite) => [sprite.position.x, sprite.position.y])).toEqual([[1, 2], [3, 4], [5, 6]]);
    expect(sprites.every((sprite) => sprite.position.z > 0)).toBe(true);
  });

  it("並べ替えと削除で、番号を付け直す（点に付くのは位置の順の番号）", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 0);
    waypointStore.add(2, 0);
    waypointStore.add(3, 0);

    waypointStore.move(0, 1);
    const afterMove = numberSprites(sceneGroup).map((sprite) => [sprite.name, sprite.position.x]);
    waypointStore.remove(0);
    const afterRemove = numberSprites(sceneGroup).map((sprite) => [sprite.name, sprite.position.x]);

    expect(afterMove).toEqual([["1", 2], ["2", 1], ["3", 3]]);
    expect(afterRemove).toEqual([["1", 1], ["2", 3]]);
  });

  it("一覧が空なら番号を出さず、パネルを閉じると番号も消える", () => {
    dispose = mountPanel(container, createContext());
    expect(numberSprites(sceneGroup)).toEqual([]);
    waypointStore.add(1, 2);
    expect(numberSprites(sceneGroup)).toHaveLength(1);

    dispose();
    dispose = undefined;

    expect(numberSprites(sceneGroup)).toEqual([]);
  });

  it("番号の色は、ゲームパッドの点の番号の色と違う", () => {
    expect(waypointNumberColor).not.toBe(gamepadWaypointColor);
  });

  it("一覧の各行にも、1 始まりの番号が付く", () => {
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    waypointStore.add(3, 4);

    const numbers = [...container.querySelectorAll("li")].map((row) => row.querySelector('[data-role="waypoint-number"]')?.textContent);

    expect(numbers).toEqual(["1", "2"]);
  });
});

describe("YAML の保存（ダウンロード）", () => {
  function stubDownload() {
    const blobs: Blob[] = [];
    vi.stubGlobal("URL", { createObjectURL: (blob: Blob) => { blobs.push(blob); return "blob:test"; }, revokeObjectURL: vi.fn() });
    const downloads: { name: string; href: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, href: this.href });
    });
    return { blobs, downloads };
  }

  function saveButton(): HTMLButtonElement {
    const button = container.querySelector<HTMLButtonElement>('[data-role="waypoint-save"]');
    if (!button) throw new Error("保存のボタンがありません");
    return button;
  }

  it("今の一覧を、send_waypoints と同じ YAML のファイルとしてダウンロードする", async () => {
    const { blobs, downloads } = stubDownload();
    dispose = mountPanel(container, createContext());
    waypointStore.add(1.5, -2);
    waypointStore.radius(0, 0.8);

    saveButton().click();

    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.name).toMatch(/^waypoints_\d{8}_\d{6}\.yaml$/);
    expect(await blobs[0]?.text()).toBe("frame_id: map\nwaypoints:\n- x: 1.500000\n  y: -2.000000\n  arrival_radius_m: 0.800000\n");
  });

  it("点が 0 個のあいだは保存できない", () => {
    const { downloads } = stubDownload();
    dispose = mountPanel(container, createContext());

    expect(saveButton().disabled).toBe(true);
    saveButton().click();
    expect(downloads).toEqual([]);

    waypointStore.add(1, 2);
    expect(saveButton().disabled).toBe(false);
  });

  it("保存してもロボットには何も送らず、一覧も変えない", () => {
    stubDownload();
    dispose = mountPanel(container, createContext());
    waypointStore.add(1, 2);
    const before = JSON.stringify(waypointStore.get());

    saveButton().click();

    expect(JSON.stringify(waypointStore.get())).toBe(before);
  });
});
