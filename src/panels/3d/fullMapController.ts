// 「地図ファイルを全部表示」と「走行軌跡を重ねる」のスイッチ（Issue #53）。既定はどちらもオフで、押したときだけ service-manager から読む。
// 読んだ点は map frame の別の層に描く。localization が動いていなくても（map への TF が無くても）、表示フレームを map にすれば見える。
import { pointCloudLimits } from "../../config.ts";
import { activeMapSource, fetchMapFile, mapFileNames, type MapFileOutcome, type MapSource } from "../../control/mapFilesClient.ts";
import { PcdParseError, parsePcd } from "../../decoding/pcdParser.ts";
import { TrajectoryParseError, parseTrajectoryCsv } from "../../decoding/trajectoryCsv.ts";
import { describeSavedMap, parseSavedMapList } from "../services/savedMaps.ts";
import type { ControlsForm } from "./controlsForm.ts";
import type { FullMapLayers } from "./fullMapLayer.ts";
import { clampPointSize } from "./pointSize.ts";

const requestHeaders = { "X-Requested-With": "tsukuchalle-viewer" };
const savedMapListPath = "/api/services/maps";

type Fetcher = typeof fetch;
type Dependencies = {
  form: Pick<ControlsForm, "fullMapSource" | "fullMap" | "fullTrajectory" | "fullMapStatus" | "mapPointSize">;
  layers: FullMapLayers;
  /** 描き直す。 */
  refresh: () => void;
  /** 表示フレームの選択肢を作り直す（map を選べるようにする）。 */
  updateFrames: () => void;
  report: (key: string, reason: string) => void;
  fetcher?: Fetcher;
};

function numberText(value: number): string {
  return value.toLocaleString("ja-JP");
}

/** 点を間引いたときの一言。 */
export function describeFullMapLoad(shownPoints: number, totalPoints: number): string {
  if (shownPoints >= totalPoints) return `地図ファイル: ${numberText(totalPoints)} 点を表示しています`;
  return `地図ファイル: 全 ${numberText(totalPoints)} 点を、上限 ${numberText(shownPoints)} 点に等間隔に間引いて表示しています（画面での間引き）`;
}

export function describeTrajectoryLoad(shownPoints: number, totalPoints: number): string {
  if (shownPoints >= totalPoints) return `走行軌跡: ${numberText(totalPoints)} 点を表示しています`;
  return `走行軌跡: 全 ${numberText(totalPoints)} 点を、上限 ${numberText(shownPoints)} 点に等間隔に間引いて表示しています`;
}

export function createFullMapController(dependencies: Dependencies): { isActive: () => boolean; dispose: () => void } {
  const { form, layers, refresh, updateFrames, report } = dependencies;
  const fetcher = dependencies.fetcher ?? fetch;
  const messages = { map: "", trajectory: "" };
  // 読み込みごとに替える。古い読み込み（スイッチを切った・元を替えた）の結果は捨てる。
  const loads = { map: undefined as AbortController | undefined, trajectory: undefined as AbortController | undefined };
  let isSavedMapListLoaded = false;
  let isSavedMapListLoading = false;
  // 読み込みの途中で画面を閉じたとき、結果を捨てるための印（関数の中から書き換えるのでオブジェクトに持つ）。
  const lifetime = { isDisposed: false };
  const isDisposed = () => lifetime.isDisposed;

  const showMessages = () => {
    const text = [messages.map, messages.trajectory].filter((message) => message !== "").join(" / ");
    form.fullMapStatus.textContent = text;
    form.fullMapStatus.hidden = text === "";
  };
  const setMessage = (kind: "map" | "trajectory", message: string) => {
    messages[kind] = message;
    showMessages();
  };
  const selectedSource = (): MapSource => (form.fullMapSource.value === "" ? activeMapSource : { kind: "saved", name: form.fullMapSource.value });
  const finishLayerChange = () => {
    updateFrames();
    refresh();
  };

  async function loadSavedMapList(): Promise<void> {
    if (isSavedMapListLoaded || isSavedMapListLoading) return;
    isSavedMapListLoading = true;
    try {
      const response = await fetcher(savedMapListPath, { headers: requestHeaders, cache: "no-store" });
      if (isDisposed()) return;
      const maps = response.ok ? parseSavedMapList(await response.json()) : null;
      if (isDisposed() || maps === null) return;
      const selectedValue = form.fullMapSource.value;
      form.fullMapSource.append(...maps.map((map) => Object.assign(document.createElement("option"), { value: map.name, textContent: describeSavedMap(map) })));
      form.fullMapSource.value = selectedValue;
      isSavedMapListLoaded = true;
    } catch {
      // 一覧が読めなくても、現在の地図は見られる。次に押したときにもう一度読む。
    } finally {
      isSavedMapListLoading = false;
    }
  }

  /** 読み込みを始める。進行中のものがあれば捨てる。 */
  function startLoad(kind: "map" | "trajectory"): AbortController {
    loads[kind]?.abort();
    const controller = new AbortController();
    loads[kind] = controller;
    return controller;
  }

  function cancelLoad(kind: "map" | "trajectory"): void {
    loads[kind]?.abort();
    loads[kind] = undefined;
  }

  async function readFile<Parsed>(
    kind: "map" | "trajectory",
    fileName: (typeof mapFileNames)[keyof typeof mapFileNames],
    parse: (buffer: ArrayBuffer) => Parsed,
    errorTypes: readonly (new (...parameters: never[]) => Error)[],
  ): Promise<{ parsed: Parsed } | { message: string } | undefined> {
    const controller = startLoad(kind);
    let outcome: MapFileOutcome<ArrayBuffer>;
    try {
      outcome = await fetchMapFile(selectedSource(), fileName, { fetcher, signal: controller.signal });
    } catch {
      return undefined;
    }
    if (controller.signal.aborted || isDisposed()) return undefined;
    if (outcome.kind === "error") return { message: outcome.message };
    try {
      return { parsed: parse(outcome.value) };
    } catch (error) {
      if (errorTypes.some((errorType) => error instanceof errorType)) return { message: `${fileName} を読めません: ${(error as Error).message}` };
      throw error;
    }
  }

  async function loadMap(): Promise<void> {
    layers.clearMap();
    setMessage("map", "地図ファイル（map.pcd）を読み込んでいます…（数十 MB あるので、少しかかります）");
    const result = await readFile("map", mapFileNames.points, (buffer) => parsePcd(buffer, pointCloudLimits.fullMapMaximumPoints), [PcdParseError]);
    if (result === undefined) return;
    if ("message" in result) {
      setMessage("map", result.message);
      form.fullMap.checked = false;
      return;
    }
    layers.showMap(result.parsed);
    setMessage("map", result.parsed.count === 0 ? "地図ファイル: map.pcd に有限な点がありません" : describeFullMapLoad(result.parsed.count, result.parsed.totalPoints));
    finishLayerChange();
  }

  async function loadTrajectory(): Promise<void> {
    layers.clearTrajectory();
    setMessage("trajectory", "走行軌跡（trajectory.csv）を読み込んでいます…");
    const decode = (buffer: ArrayBuffer) => parseTrajectoryCsv(new TextDecoder("utf-8").decode(buffer), pointCloudLimits.trajectoryMaximumPoints);
    const result = await readFile("trajectory", mapFileNames.trajectory, decode, [TrajectoryParseError]);
    if (result === undefined) return;
    if ("message" in result) {
      setMessage("trajectory", result.message);
      form.fullTrajectory.checked = false;
      return;
    }
    if (result.parsed.count < 2) {
      setMessage("trajectory", "走行軌跡: trajectory.csv に線を引ける点（2 点以上）がありません");
      return;
    }
    layers.showTrajectory(result.parsed.positions);
    setMessage("trajectory", describeTrajectoryLoad(result.parsed.count, result.parsed.totalPoints));
    finishLayerChange();
  }

  function clear(kind: "map" | "trajectory"): void {
    cancelLoad(kind);
    if (kind === "map") layers.clearMap();
    else layers.clearTrajectory();
    report(kind === "map" ? "fullMap" : "fullTrajectory", "");
    setMessage(kind, "");
    finishLayerChange();
  }

  const onMapChange = () => {
    if (form.fullMap.checked) {
      void loadSavedMapList();
      void loadMap();
    } else {
      clear("map");
    }
  };
  const onTrajectoryChange = () => {
    if (form.fullTrajectory.checked) {
      void loadSavedMapList();
      void loadTrajectory();
    } else {
      clear("trajectory");
    }
  };
  const onSourceChange = () => {
    if (form.fullMap.checked) void loadMap();
    if (form.fullTrajectory.checked) void loadTrajectory();
  };
  const onSourceFocus = () => { void loadSavedMapList(); };
  const applyPointSize = () => { layers.setPointSize(clampPointSize(form.mapPointSize.value)); };

  applyPointSize();
  form.fullMap.addEventListener("change", onMapChange);
  form.fullTrajectory.addEventListener("change", onTrajectoryChange);
  form.fullMapSource.addEventListener("change", onSourceChange);
  form.fullMapSource.addEventListener("focus", onSourceFocus);
  form.mapPointSize.addEventListener("input", applyPointSize);
  form.mapPointSize.addEventListener("change", applyPointSize);
  return {
    isActive: () => form.fullMap.checked || form.fullTrajectory.checked,
    dispose() {
      lifetime.isDisposed = true;
      cancelLoad("map");
      cancelLoad("trajectory");
      form.fullMap.removeEventListener("change", onMapChange);
      form.fullTrajectory.removeEventListener("change", onTrajectoryChange);
      form.fullMapSource.removeEventListener("change", onSourceChange);
      form.fullMapSource.removeEventListener("focus", onSourceFocus);
      form.mapPointSize.removeEventListener("input", applyPointSize);
      form.mapPointSize.removeEventListener("change", applyPointSize);
      layers.dispose();
    },
  };
}
