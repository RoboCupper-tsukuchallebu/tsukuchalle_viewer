import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ParameterRequestTimeoutError, type FoxgloveClient } from "../src/connection/foxgloveClient.ts";
import type { Parameter } from "../src/connection/protocol.ts";
import { buildTuningChangeRequest, tuningItems } from "../src/control/lightnavTuning.ts";
import { LightnavTuningSession } from "../src/panels/parameters/lightnavTuningSession.ts";

const nameOf = (shortName: string): string => {
  const found = tuningItems.find((item) => item.shortName === shortName);
  if (found === undefined) {
    throw new Error(`項目が無い: ${shortName}`);
  }
  return found.parameterName;
};

type Deferred<Value> = { resolve: (value: Value) => void; reject: (error: Error) => void; promise: Promise<Value> };

function createDeferred<Value>(): Deferred<Value> {
  let resolve: (value: Value) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { resolve, reject, promise };
}

type GetCall = Deferred<Parameter[]> & { names: string[] };
type StubClient = { client: FoxgloveClient; getCalls: GetCall[]; setCalls: (Deferred<Parameter[]> & { parameters: Parameter[] })[] };

/** getParameters・setParameters の返事を、試験が好きな時に返せる偽の接続。 */
function createStubClient(): StubClient {
  const getCalls: GetCall[] = [];
  const setCalls: StubClient["setCalls"] = [];
  const client = {
    state: "connected",
    hasCapability: () => true,
    on: () => () => undefined,
    getParameters: (names: string[]) => {
      const deferred = { ...createDeferred<Parameter[]>(), names };
      getCalls.push(deferred);
      return deferred.promise;
    },
    setParameters: (parameters: Parameter[]) => {
      const deferred = { ...createDeferred<Parameter[]>(), parameters };
      setCalls.push(deferred);
      return deferred.promise;
    },
  } as unknown as FoxgloveClient;
  return { client, getCalls, setCalls };
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(1_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

const ordinaryReading: Parameter[] = [
  { name: nameOf("inflation_radius_m"), value: 0.4, type: "float64" },
  { name: nameOf("arc_candidate_count"), value: 15 },
  { name: nameOf("w_max"), value: 0.4, type: "float64" },
];

async function startedSession(stub: StubClient): Promise<LightnavTuningSession> {
  const session = new LightnavTuningSession(stub.client, () => undefined);
  session.start();
  // 要求は、obstacle_monitor・controller_node・lightnav_mission・（版によって無い名前: memory_unobserved、局所経路の 2 組）の順。
  stub.getCalls[0]?.resolve(ordinaryReading.slice(0, 1));
  stub.getCalls[1]?.resolve(ordinaryReading.slice(1));
  stub.getCalls[2]?.resolve([]);
  stub.getCalls[3]?.reject(new Error("timeout"));
  // 版によって無い名前の組（局所経路）も、このロボットには無い
  stub.getCalls[4]?.reject(new Error("timeout"));
  stub.getCalls[5]?.reject(new Error("timeout"));
  await flush();
  return session;
}

function changesOf(texts: Record<string, string>, current: Record<string, number>) {
  return buildTuningChangeRequest(new Map(Object.entries(texts).map(([name, text]) => [nameOf(name), text])), new Map(Object.entries(current).map(([name, value]) => [nameOf(name), value]))).changes;
}

describe("読み直し", () => {
  test("ノードごとに別の要求で頼み、ロボットの版によって無い名前はさらに別の要求にする。失敗した要求があっても、ほかの値は出る", async () => {
    // Arrange
    const stub = createStubClient();

    // Act
    const session = await startedSession(stub);

    // Assert
    expect(stub.getCalls.map((call) => call.names.length)).toEqual([8, 5, 2, 1, 3, 2]);
    expect(stub.getCalls[0]?.names.every((name) => name.startsWith("/obstacle_monitor."))).toBe(true);
    expect(stub.getCalls[1]?.names.every((name) => name.startsWith("/controller_node."))).toBe(true);
    expect(stub.getCalls[2]?.names.every((name) => name.startsWith("/lightnav_mission."))).toBe(true);
    expect(stub.getCalls[3]?.names).toEqual([nameOf("memory_unobserved_max_age_s")]);
    expect(stub.getCalls[4]?.names).toEqual([nameOf("local_plan_enabled"), nameOf("local_goal_distance_m"), nameOf("local_plan_min_clearance_m")]);
    expect(stub.getCalls[5]?.names).toEqual([nameOf("local_plan_full_speed_clearance_m"), nameOf("local_plan_speed_check_m")]);
    expect(session.readings.get(nameOf("inflation_radius_m"))).toEqual({ value: 0.4, readAtMs: 1_000_000 });
    expect(session.readings.get(nameOf("arc_candidate_count"))?.value).toBe(15);
    expect(session.readings.has(nameOf("memory_unobserved_max_age_s"))).toBe(false);
    expect(session.readings.has(nameOf("v_avoid"))).toBe(false); // 返ってこなかった項目は「読めていません」のまま
  });

  test("返ってこなかった項目の時刻は更新しない（古いまま）", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);
    vi.setSystemTime(1_004_000);

    // Act
    const pending = session.readNow();
    stub.getCalls[6]?.resolve([]);
    stub.getCalls[7]?.resolve([{ name: nameOf("w_max"), value: 0.5, type: "float64" }]);
    [8, 9, 10, 11].forEach((index) => stub.getCalls[index]?.resolve([]));
    await pending;

    // Assert
    expect(session.readings.get(nameOf("w_max"))).toEqual({ value: 0.5, readAtMs: 1_004_000 });
    expect(session.readings.get(nameOf("inflation_radius_m"))?.readAtMs).toBe(1_000_000);
  });

  test("1 つのノードが応答しなくても、ほかのノードは読み直され、止まっているノードの値だけが古くなる", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);
    vi.setSystemTime(1_004_000);

    // Act（controller_node の要求だけ、返事が来ない）
    const pending = session.readNow();
    stub.getCalls[6]?.resolve([{ name: nameOf("inflation_radius_m"), value: 0.5, type: "float64" }]);
    stub.getCalls[8]?.resolve([{ name: nameOf("final_arrival_radius_m"), value: 0.6, type: "float64" }]);
    [9, 10, 11].forEach((index) => stub.getCalls[index]?.resolve([]));
    await flush();
    vi.setSystemTime(1_008_000);
    const secondPending = session.readNow(); // 止まっている要求は重ねて送らず、ほかは送る

    // Assert
    expect(session.readings.get(nameOf("inflation_radius_m"))).toEqual({ value: 0.5, readAtMs: 1_004_000 });
    expect(session.readings.get(nameOf("final_arrival_radius_m"))?.value).toBe(0.6);
    expect(session.readings.get(nameOf("w_max"))?.readAtMs).toBe(1_000_000); // 止まっているノードは古いまま
    expect(stub.getCalls.slice(12).map((call) => call.names[0]?.split(".")[0])).toEqual([
      "/obstacle_monitor", "/lightnav_mission", "/obstacle_monitor", "/controller_node", "/controller_node",
    ]);
    stub.getCalls[7]?.resolve([]);
    await pending;
    void secondPending;
  });

  test("前の読み直しの返事が来るまでと、適用の返事を待っている間は、送らない", async () => {
    // Arrange
    const stub = createStubClient();
    const session = new LightnavTuningSession(stub.client, () => undefined);
    void session.readNow();
    await session.readNow();
    expect(stub.getCalls).toHaveLength(6);
    stub.getCalls.forEach((call) => {
      call.resolve([]);
    });
    await flush();

    // Act
    void session.apply(changesOf({ w_max: "0.5" }, { w_max: 0.4 }));
    await session.readNow();

    // Assert
    expect(stub.getCalls).toHaveLength(6);
  });

  test("適用の間に始まった読み直しの古い返事で、今の値を上書きしない", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);
    const pendingRead = session.readNow();
    const pendingApply = session.apply(changesOf({ w_max: "0.5" }, { w_max: 0.4 }));

    // Act
    stub.setCalls[0]?.resolve([{ name: nameOf("w_max"), value: 0.5, type: "float64" }]);
    await pendingApply;
    stub.getCalls[6]?.resolve([]);
    stub.getCalls[7]?.resolve([{ name: nameOf("w_max"), value: 0.4, type: "float64" }]);
    [8, 9, 10, 11].forEach((index) => stub.getCalls[index]?.resolve([]));
    await pendingRead;

    // Assert
    expect(session.readings.get(nameOf("w_max"))?.value).toBe(0.5);
  });
});

describe("適用", () => {
  test("項目ごとに、受け付けた・受け付けなかったを分けて文にし、受け付けなかった項目には今の値と補足を付ける", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);
    const changes = changesOf({ inflation_radius_m: "0.2", w_max: "0.5" }, { inflation_radius_m: 0.4, w_max: 0.4 });

    // Act
    const pending = session.apply(changes);
    stub.setCalls[0]?.resolve([
      { name: nameOf("inflation_radius_m"), value: 0.4, type: "float64" }, // 起動時の値より小さいので、ノードが拒んだ
      { name: nameOf("w_max"), value: 0.5, type: "float64" },
    ]);
    const outcome = await pending;

    // Assert
    expect(stub.setCalls).toHaveLength(1);
    expect(outcome.acceptedParameterNames).toEqual([nameOf("w_max")]);
    expect(outcome.isError).toBe(true);
    expect(outcome.messages).toEqual([
      "障害物を膨らませる幅: ロボットが受け付けませんでした（今の値: 0.40 m）。起動時の値より小さい値は受け付けられません。理由はロボット側のログにあります。",
      "旋回の最大の速さ: 0.40 rad/s → 0.50 rad/s: 変えました",
    ]);
    expect(session.readings.get(nameOf("w_max"))?.value).toBe(0.5);
  });

  test("空の返事（ノードが応答せず、ブリッジが空の一覧を返すとき）は、受け付けたことにせず、時刻を更新せず、すぐ読み直す", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);
    vi.setSystemTime(1_006_000);

    // Act
    const pending = session.apply(changesOf({ w_max: "0.5" }, { w_max: 0.4 }));
    stub.setCalls[0]?.resolve([]);
    const outcome = await pending;
    await flush();

    // Assert
    expect(outcome.acceptedParameterNames).toEqual([]);
    expect(session.readings.get(nameOf("w_max"))).toEqual({ value: 0.4, readAtMs: 1_000_000 });
    expect(stub.getCalls).toHaveLength(12); // 最初の 6 つと、すぐの読み直し 6 つ
  });

  test("応答がない・接続が切れたときは、受け付けたことにしない", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);

    // Act
    const pending = session.apply(changesOf({ w_max: "0.5" }, { w_max: 0.4 }));
    stub.setCalls[0]?.reject(new Error("disconnected"));
    const outcome = await pending;

    // Assert
    expect(outcome).toEqual({ messages: ["接続が切れました。変わったかどうか分かりません"], isError: true, acceptedParameterNames: [] });
  });

  test("書き込みの時間切れは、反映された可能性を言い、受け付けたことにせず、すぐ読み直す", async () => {
    // Arrange
    const stub = createStubClient();
    const session = await startedSession(stub);

    // Act
    const pending = session.apply(changesOf({ w_max: "0.5" }, { w_max: 0.4 }));
    stub.setCalls[0]?.reject(new ParameterRequestTimeoutError());
    const outcome = await pending;
    await flush();

    // Assert
    expect(outcome.acceptedParameterNames).toEqual([]);
    expect(outcome.isError).toBe(true);
    expect(outcome.messages[0]).toContain("ロボット側では反映された可能性があります");
    expect(outcome.messages[0]).toContain("読み直した今の値を確認してください");
    expect(stub.getCalls).toHaveLength(12); // 自動で読み直している
  });

  test("書き込み用の接続が無い（閲覧先を変えている）ときは、送れない", async () => {
    // Arrange
    const session = new LightnavTuningSession(null, () => undefined);

    // Act
    const outcome = await session.apply(changesOf({ w_max: "0.5" }, { w_max: 0.4 }));

    // Assert
    expect(outcome.messages).toEqual(["送れませんでした"]);
    expect(session.isConnected).toBe(false);
  });
});
