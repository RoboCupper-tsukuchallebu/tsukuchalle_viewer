// @vitest-environment happy-dom
import { Scene } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pointCloudLimits } from "../../src/config.ts";
import { createControlsForm } from "../../src/panels/3d/controlsForm.ts";
import { createFrameSelection } from "../../src/panels/3d/frameSelection.ts";
import { createFullMapController, describeFullMapLoad } from "../../src/panels/3d/fullMapController.ts";
import { createFullMapLayers } from "../../src/panels/3d/fullMapLayer.ts";
import { TransformTree } from "../../src/panels/3d/transformTree.ts";

const pcdHeader = (points: number, data = "binary") => `VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH ${String(points)}\nHEIGHT 1\nPOINTS ${String(points)}\nDATA ${data}\n`;

function pcdBytes(points: readonly (readonly number[])[]): ArrayBuffer {
  const header = new TextEncoder().encode(pcdHeader(points.length));
  const buffer = new ArrayBuffer(header.length + points.length * 12);
  new Uint8Array(buffer).set(header);
  const view = new DataView(buffer, header.length);
  points.forEach((point, index) => { point.forEach((value, axis) => { view.setFloat32((index * 3 + axis) * 4, value, true); }); });
  return buffer;
}

const csvBytes = (text: string) => new TextEncoder().encode(text).buffer;
const trajectoryText = "stamp_sec,x,y,z,roll,pitch,yaw,position_std_m\n0,0,0,0,0,0,0,0\n1,1,1,0,0,0,0,0\n2,2,1,0,0,0,0,0\n";

type Reply = { status: number; body?: unknown; bytes?: ArrayBuffer };
function createFetcher(replies: Record<string, Reply>) {
  return vi.fn().mockImplementation((url: string) => {
    const reply = replies[url] ?? { status: 404, body: { error: "not found" } };
    return Promise.resolve({
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: () => Promise.resolve(reply.body),
      arrayBuffer: () => Promise.resolve(reply.bytes ?? new ArrayBuffer(0)),
    });
  });
}

const savedMapList = { maps: [{ name: "course", modified_at: "2026-12-03T07:00:00Z", is_replaced: false, has_map_pcd: true, has_map_yaml: true }] };

let disposers: (() => void)[] = [];
afterEach(() => {
  disposers.forEach((dispose) => { dispose(); });
  disposers = [];
});

function setUp(replies: Record<string, Reply>) {
  const form = createControlsForm();
  const scene = new Scene();
  const layers = createFullMapLayers(scene);
  const refresh = vi.fn();
  const updateFrames = vi.fn();
  const report = vi.fn();
  const fetcher = createFetcher(replies);
  const controller = createFullMapController({ form, layers, refresh, updateFrames, report, fetcher });
  disposers.push(() => { controller.dispose(); });
  const turn = (input: HTMLInputElement, isOn: boolean) => {
    input.checked = isOn;
    input.dispatchEvent(new Event("change"));
  };
  return { form, scene, layers, refresh, updateFrames, report, fetcher, controller, turn };
}

describe("既定", () => {
  it("どちらもオフで、何も読み込まず、何も描かない", () => {
    const { form, fetcher, layers, scene, controller } = setUp({});

    expect(form.fullMap.checked).toBe(false);
    expect(form.fullTrajectory.checked).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(layers.entries()).toEqual([]);
    expect(scene.children).toHaveLength(0);
    expect(controller.isActive()).toBe(false);
    expect(form.fullMapStatus.hidden).toBe(true);
  });
});

describe("地図ファイルを全部表示", () => {
  it("押すと現在の地図の map.pcd を読み、map frame の層に描く（トピックの保存地図とは別）", async () => {
    const { form, fetcher, layers, scene, turn, refresh, updateFrames, controller } = setUp({
      "/api/services/active_map/map.pcd": { status: 200, bytes: pcdBytes([[0, 0, 0], [1, 1, 1]]) },
      "/api/services/maps": { status: 200, body: savedMapList },
    });

    turn(form.fullMap, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(1); });

    expect(fetcher).toHaveBeenCalledWith("/api/services/active_map/map.pcd", expect.anything());
    expect(layers.entries()[0]).toMatchObject({ key: "fullMap", frame: "map" });
    expect(scene.children).toHaveLength(1);
    expect(form.fullMapStatus.textContent).toBe("地図ファイル: 2 点を表示しています");
    expect(updateFrames).toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    expect(controller.isActive()).toBe(true);
  });

  it("上限（3,500,000 点）を超える map.pcd は、実際に間引いて描き、画面に間引いたと出す", async () => {
    const { form, layers, turn } = setUp({ "/api/services/active_map/map.pcd": { status: 200, bytes: pcdBytes(Array.from({ length: 3_600_000 }, (_, index) => [index, 0, 0])) } });

    turn(form.fullMap, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(1); }, { timeout: 20_000 });

    expect(form.fullMapStatus.textContent).toBe("地図ファイル: 全 3,600,000 点を、上限 3,500,000 点に等間隔に間引いて表示しています（画面での間引き）");
  }, 30_000);

  it("上限を超えたときと超えないときの一言", () => {
    expect(pointCloudLimits.fullMapMaximumPoints).toBe(3_500_000);
    expect(describeFullMapLoad(3_500_000, 4_200_000)).toBe("地図ファイル: 全 4,200,000 点を、上限 3,500,000 点に等間隔に間引いて表示しています（画面での間引き）");
    expect(describeFullMapLoad(2_961_234, 2_961_234)).toBe("地図ファイル: 2,961,234 点を表示しています");
  });

  it("切ると層を捨てて何も描かず、表示フレームの選択肢も作り直す", async () => {
    const { form, scene, layers, turn, updateFrames, report } = setUp({ "/api/services/active_map/map.pcd": { status: 200, bytes: pcdBytes([[0, 0, 0]]) } });
    turn(form.fullMap, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(1); });
    updateFrames.mockClear();

    turn(form.fullMap, false);

    expect(layers.entries()).toEqual([]);
    expect(scene.children).toHaveLength(0);
    expect(updateFrames).toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith("fullMap", "");
    expect(form.fullMapStatus.hidden).toBe(true);
  });

  it("読み込みの途中で切ったら、あとで届いた結果は描かない", async () => {
    let release: (() => void) | undefined;
    const form = createControlsForm();
    const layers = createFullMapLayers(new Scene());
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const fetcher = vi.fn().mockImplementation(async () => {
      await pending;
      return { ok: true, status: 200, json: () => Promise.resolve({}), arrayBuffer: () => Promise.resolve(pcdBytes([[0, 0, 0]])) };
    });
    const controller = createFullMapController({ form, layers, refresh: vi.fn(), updateFrames: vi.fn(), report: vi.fn(), fetcher });
    disposers.push(() => { controller.dispose(); });

    form.fullMap.checked = true;
    form.fullMap.dispatchEvent(new Event("change"));
    form.fullMap.checked = false;
    form.fullMap.dispatchEvent(new Event("change"));
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(layers.entries()).toEqual([]);
  });

  it("map.pcd が無い・読めないときは、理由を出してスイッチを戻す（何も描かない）", async () => {
    const { form, layers, turn } = setUp({ "/api/services/active_map/map.pcd": { status: 404, body: { error: "map.pcd was not found" } } });

    turn(form.fullMap, true);
    await vi.waitFor(() => { expect(form.fullMap.checked).toBe(false); });

    expect(form.fullMapStatus.textContent).toContain("map.pcd（現在の地図（data/map））がありません");
    expect(layers.entries()).toEqual([]);
  });

  it("binary_compressed の map.pcd は、未対応の理由を出して描かない", async () => {
    const compressed = new TextEncoder().encode(pcdHeader(1, "binary_compressed") + "xxxx").buffer;
    const { form, layers, turn } = setUp({ "/api/services/active_map/map.pcd": { status: 200, bytes: compressed } });

    turn(form.fullMap, true);
    await vi.waitFor(() => { expect(form.fullMap.checked).toBe(false); });

    expect(form.fullMapStatus.textContent).toContain("binary_compressed");
    expect(layers.entries()).toEqual([]);
  });

  it("保存した地図を選ぶと、その名前の map.pcd を読み直す", async () => {
    const { form, fetcher, layers, turn } = setUp({
      "/api/services/active_map/map.pcd": { status: 200, bytes: pcdBytes([[0, 0, 0]]) },
      "/api/services/maps/course/map.pcd": { status: 200, bytes: pcdBytes([[0, 0, 0], [1, 0, 0], [2, 0, 0]]) },
      "/api/services/maps": { status: 200, body: savedMapList },
    });
    turn(form.fullMap, true);
    await vi.waitFor(() => { expect([...form.fullMapSource.options].map((option) => option.value)).toEqual(["", "course"]); });

    form.fullMapSource.value = "course";
    form.fullMapSource.dispatchEvent(new Event("change"));
    await vi.waitFor(() => { expect(form.fullMapStatus.textContent).toBe("地図ファイル: 3 点を表示しています"); });

    expect(fetcher).toHaveBeenCalledWith("/api/services/maps/course/map.pcd", expect.anything());
    expect(layers.entries()).toHaveLength(1);
  });

  it("保存した地図の一覧が読めなくても、現在の地図は見られる", async () => {
    const { form, layers, turn } = setUp({
      "/api/services/active_map/map.pcd": { status: 200, bytes: pcdBytes([[0, 0, 0]]) },
      "/api/services/maps": { status: 409, body: { error: "the saved maps directory (data/maps) was not found" } },
    });

    turn(form.fullMap, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(1); });

    expect(form.fullMapSource.options).toHaveLength(1);
  });
});

describe("走行軌跡を重ねる", () => {
  it("押すと trajectory.csv を読み、線で描く。地図のスイッチとは独立", async () => {
    const { form, fetcher, layers, turn } = setUp({
      "/api/services/active_map/trajectory.csv": { status: 200, bytes: csvBytes(trajectoryText) },
      "/api/services/maps": { status: 200, body: savedMapList },
    });

    turn(form.fullTrajectory, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(1); });

    expect(fetcher).not.toHaveBeenCalledWith("/api/services/active_map/map.pcd", expect.anything());
    expect(layers.entries()[0]).toMatchObject({ key: "fullTrajectory", frame: "map" });
    expect(form.fullMapStatus.textContent).toBe("走行軌跡: 3 点を表示しています");
  });

  it("切ると線を消す", async () => {
    const { form, layers, scene, turn } = setUp({ "/api/services/active_map/trajectory.csv": { status: 200, bytes: csvBytes(trajectoryText) } });
    turn(form.fullTrajectory, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(1); });

    turn(form.fullTrajectory, false);

    expect(layers.entries()).toEqual([]);
    expect(scene.children).toHaveLength(0);
  });

  it("2 点に満たない軌跡は、線にできないと言う", async () => {
    const { form, layers, turn } = setUp({
      "/api/services/active_map/trajectory.csv": { status: 200, bytes: csvBytes("stamp_sec,x,y,z\n0,0,0,0\n") },
    });

    turn(form.fullTrajectory, true);
    await vi.waitFor(() => { expect(form.fullMapStatus.textContent).toContain("2 点以上"); });

    expect(layers.entries()).toEqual([]);
  });

  it("地図と軌跡を同時に出せて、画面を閉じると両方捨てる", async () => {
    const { form, layers, scene, turn, controller } = setUp({
      "/api/services/active_map/map.pcd": { status: 200, bytes: pcdBytes([[0, 0, 0]]) },
      "/api/services/active_map/trajectory.csv": { status: 200, bytes: csvBytes(trajectoryText) },
    });
    turn(form.fullMap, true);
    turn(form.fullTrajectory, true);
    await vi.waitFor(() => { expect(layers.entries()).toHaveLength(2); });

    controller.dispose();

    expect(scene.children).toHaveLength(0);
  });
});

describe("localization が動いていない（map への TF が無い）とき", () => {
  const odomOnly = () => {
    const tree = new TransformTree();
    tree.update({ transforms: [{ header: { frame_id: "odom" }, child_frame_id: "base_link", transform: { translation: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }] }, false, 0);
    return tree;
  };

  it("全表示が入っている間だけ、表示フレームの選択肢に map を出して選ぶ（TF が空でも出る）", () => {
    localStorage.clear();
    const select = document.createElement("select");
    let isOffered = false;
    const selection = createFrameSelection(select, odomOnly(), vi.fn(), () => false, () => isOffered);
    selection.update();
    expect([...select.options].map((option) => option.value)).toEqual(["base_link", "odom"]);
    expect(selection.selectedFrame).toBe("base_link");

    isOffered = true;
    selection.update();
    expect([...select.options].map((option) => option.value)).toEqual(["base_link", "map", "odom"]);
    expect(selection.selectedFrame).toBe("map");
    expect(select.disabled).toBe(false);

    const emptySelect = document.createElement("select");
    const emptySelection = createFrameSelection(emptySelect, new TransformTree(), vi.fn(), () => false, () => true);
    emptySelection.update();
    expect(emptySelection.selectedFrame).toBe("map");
    expect([...emptySelect.options].map((option) => option.value)).toEqual(["map"]);
  });

  it("map frame の層は、表示フレームが map なら TF が無くても同じ座標で見える（変換は恒等）", () => {
    const tree = new TransformTree();
    expect(tree.lookup("map", "map")?.translation.length()).toBe(0);
  });
});
