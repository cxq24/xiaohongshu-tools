const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");

const root = path.resolve(__dirname, "..");
const clone = (value) => JSON.parse(JSON.stringify(value));
const outcomes = [];

function environment(settings = {}, backing) {
  const store = backing || { local: {}, cloud: [], calls: [], settings };
  let now = 1800000000000;
  let timerId = 0;
  const timers = new Map();
  const tick = async (duration) => {
    now += duration;
    for (const [id, timer] of timers) {
      if (timer.due <= now) {
        timers.delete(id);
        timer.callback();
      }
    }
    for (let index = 0; index < 40; index += 1) await Promise.resolve();
  };
  const api = {
    async getStorageInfo() {
      return { keys: Object.keys(store.local) };
    },
    async getStorage({ key }) {
      return { data: store.local[key] };
    },
    async setStorage({ key, data }) {
      if (store.settings.nativeWriteError)
        throw new Error("native write rejected");
      store.local[key] = data;
      return { errMsg: "setStorage:ok" };
    },
    async queryCloudStorage(options) {
      store.calls.push({ method: "query", options: clone(options) });
      if (store.settings.cloudDenied) throw { errCode: 1006 };
      if (store.settings.queryError) throw new Error("injected read error");
      return { items: clone(store.cloud) };
    },
    async addCloudStorage(options) {
      return writeCloud("add", options);
    },
    async updateCloudStorage(options) {
      return writeCloud("update", options);
    },
    async submitScore(options) {
      store.calls.push({ method: "submit", options });
      if (store.settings.rankDenied) throw { errCode: 1005 };
      return { score: options.score };
    },
    async getRankList() {
      store.calls.push({ method: "list" });
      return { data: [] };
    },
    async getMyRank() {
      return { status: "NOT_PARTICIPATING", rank: null, score: null };
    },
  };
  async function writeCloud(method, options) {
    store.calls.push({ method, options: clone(options) });
    const content = options.items[0].content;
    assert.equal(typeof content, "object", "cloud content is a full object");
    const id =
      method === "add" ? "000000000000000000000001" : options.items[0].id;
    if (store.settings.writeOutcome === "FAILED")
      return { data: [{ id, status: "FAILED" }] };
    if (store.settings.writeOutcome !== "UNKNOWN_ABSENT") {
      const record = {
        id,
        collection: options.collection,
        content: clone(content),
      };
      if (method === "add") store.cloud.push(record);
      else
        store.cloud[store.cloud.findIndex((entry) => entry.id === id)] = record;
    }
    if (store.settings.writeOutcome === "THROW_COMMITTED")
      throw { errCode: 2004 };
    const unknown = ["UNKNOWN_ABSENT", "UNKNOWN_COMMITTED"].includes(
      store.settings.writeOutcome,
    );
    return {
      data: [
        { id: unknown ? "" : id, status: unknown ? "UNKNOWN" : "SUCCESS" },
      ],
    };
  }
  const context = vm.createContext({
    window: {
      crypto: webcrypto,
      localStorage: {
        getItem() {
          throw new Error("host accessed browser storage");
        },
        setItem() {
          throw new Error("host accessed browser storage");
        },
      },
      xhs: {
        launchOptions: {
          miniToolEnv: { buildVersion: settings.version || 9510001 },
        },
        miniTool: api,
      },
    },
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    Uint32Array,
    setTimeout(callback, delay) {
      const id = ++timerId;
      timers.set(id, { callback, due: now + delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });
  for (const file of ["catalog.js", "engine.js", "cloud.js", "platform.js"]) {
    vm.runInContext(
      fs.readFileSync(path.join(root, "build", file), "utf8"),
      context,
    );
  }
  return {
    context,
    store,
    api,
    tick,
    timers,
    platform: context.TreasurePlatform,
    cloud: context.TreasureCloud,
    engine: context.TreasureEngine,
  };
}

function localState(env, profile = "a".repeat(32), roll = 0) {
  let state = env.engine.initialState();
  state = env.engine.purchase(state, "stage-1", roll);
  state = env.engine.unseal(state);
  state = env.engine.appraise(state);
  state = env.engine.settle(state, true);
  state.profileId = profile;
  state.revision = 4;
  return clone(state);
}

function record(state, operationId = state.profileId + ":" + state.revision) {
  return {
    id: "000000000000000000000001",
    collection: "collector_vault_profiles_v1",
    content: { formatVersion: 1, operationId, state: clone(state) },
  };
}

async function test(name, run) {
  await run();
  outcomes.push({ name, passed: true });
  console.log("PASS", name);
}

async function main() {
  await test("旧本机存档升级后保留金币、库存和声望", async () => {
    const env = environment({ version: 9460001 });
    const legacy = localState(env);
    delete legacy.journal;
    delete legacy.profileId;
    delete legacy.revision;
    env.store.local["collector-vault-v1"] = JSON.stringify(legacy);
    const loaded = await env.platform.load();
    assert.equal(loaded.coins, legacy.coins);
    assert.equal(loaded.reputation, legacy.reputation);
    assert.equal(loaded.profileId.length, 32);
    assert.equal(loaded.revision, 0);
    assert.equal(env.cloud.isAvailable(), false);
  });
  await test("首次云备份与重复点击不重复建档", async () => {
    const env = environment();
    let state = await env.platform.load();
    state = env.engine.purchase(state, "stage-1", 0);
    await env.platform.save(state);
    assert.equal(await env.cloud.backup(), true);
    assert.equal(await env.cloud.backup(), true);
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      1,
    );
    assert.equal(env.cloud.getStatus().kind, "synced");
    assert.equal(
      env.store.cloud[0].content.state.pending.itemId,
      state.pending.itemId,
    );
  });
  await test("同账号换设备恢复完整未拆封箱子", async () => {
    const env = environment();
    const original = localState(env);
    const pending = env.engine.purchase(original, "stage-1", 9999);
    pending.revision += 1;
    env.store.cloud = [record(pending)];
    const loaded = await env.platform.load();
    assert.deepEqual(clone(loaded), clone(pending));
    assert.equal(
      JSON.parse(env.store.local["collector-vault-v1"]).pending.itemId,
      "item-1-8",
    );
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      0,
    );
  });
  await test("本机和账号档案不同时保留两份并明确恢复", async () => {
    const env = environment();
    const local = localState(env, "a".repeat(32));
    const cloud = localState(env, "b".repeat(32), 9999);
    env.store.local["collector-vault-v1"] = JSON.stringify(local);
    env.store.cloud = [record(cloud)];
    const loaded = await env.platform.load();
    assert.equal(loaded.profileId, local.profileId);
    assert.equal(env.cloud.getStatus().kind, "conflict");
    assert.equal(await env.cloud.backup(), false);
    assert.equal(
      env.store.calls.filter((call) => call.method === "update").length,
      0,
    );
    const restored = await env.cloud.restore();
    assert.equal(restored.profileId, cloud.profileId);
    assert.deepEqual(
      JSON.parse(env.store.local["collector-vault-v1:before-cloud"]),
      local,
    );
    const next = env.engine.commission(restored, 1800000000000);
    await env.platform.save(next);
    assert.equal(next.revision, cloud.revision + 1);
  });
  await test("已提交但返回 UNKNOWN 时查询确认且只写一次", async () => {
    const env = environment({ writeOutcome: "UNKNOWN_COMMITTED" });
    const state = await env.platform.load();
    await env.platform.save(env.engine.purchase(state, "stage-1", 0));
    assert.equal(await env.cloud.backup(), true);
    assert.equal(env.cloud.getStatus().kind, "synced");
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      1,
    );
    assert.equal(
      JSON.parse(env.store.local["collector-vault-v1:cloud-attempt"]),
      null,
    );
  });
  await test("写入结果未知时重启和再次点击均不重发", async () => {
    const env = environment({ writeOutcome: "UNKNOWN_ABSENT" });
    const state = await env.platform.load();
    await env.platform.save(env.engine.purchase(state, "stage-1", 0));
    assert.equal(await env.cloud.backup(), false);
    assert.equal(env.cloud.getStatus().kind, "unknown");
    assert.equal(await env.cloud.backup(), false);
    const reopened = environment({}, env.store);
    await reopened.platform.load();
    assert.equal(reopened.cloud.getStatus().kind, "unknown");
    assert.equal(await reopened.cloud.backup(), false);
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      1,
    );
  });
  await test("延迟落库后可核对成功并继续备份", async () => {
    const env = environment({ writeOutcome: "UNKNOWN_ABSENT" });
    let state = await env.platform.load();
    state = env.engine.purchase(state, "stage-1", 0);
    await env.platform.save(state);
    await env.cloud.backup();
    const operation = env.store.calls.find((call) => call.method === "add");
    env.store.cloud.push({
      id: "000000000000000000000001",
      collection: "collector_vault_profiles_v1",
      content: operation.options.items[0].content,
    });
    assert.equal(await env.cloud.check(), true);
    assert.equal(env.cloud.getStatus().kind, "synced");
    env.store.settings.writeOutcome = undefined;
    await env.platform.save(env.engine.unseal(state));
    assert.equal(await env.cloud.backup(), true);
    assert.equal(
      env.store.calls.filter((call) => call.method === "update").length,
      1,
    );
  });
  await test("2004 业务错误通过查询确认已经完成的写入", async () => {
    const env = environment({ writeOutcome: "THROW_COMMITTED" });
    const state = await env.platform.load();
    await env.platform.save(env.engine.purchase(state, "stage-1", 0));
    assert.equal(await env.cloud.backup(), true);
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      1,
    );
  });
  await test("逐项 FAILED 保留本机且允许稍后重试", async () => {
    const env = environment({ writeOutcome: "FAILED" });
    const state = await env.platform.load();
    await env.platform.save(env.engine.purchase(state, "stage-1", 0));
    assert.equal(await env.cloud.backup(), false);
    assert.equal(env.cloud.getStatus().kind, "error");
    assert.equal(
      JSON.parse(env.store.local["collector-vault-v1:cloud-attempt"]),
      null,
    );
    env.store.settings.writeOutcome = undefined;
    assert.equal(await env.cloud.backup(), true);
  });
  await test("读云失败不会被当作无存档而自动创建", async () => {
    const env = environment({ queryError: true });
    const local = localState(env);
    env.store.local["collector-vault-v1"] = JSON.stringify(local);
    const loaded = await env.platform.load();
    assert.equal(loaded.reputation, local.reputation);
    await env.platform.save(env.engine.commission(loaded, 1800000000000));
    await env.tick(120000);
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      0,
    );
  });
  await test("云存储未授权时本机保存继续工作", async () => {
    const env = environment({ cloudDenied: true });
    const state = await env.platform.load();
    assert.equal(env.cloud.isAvailable(), false);
    await env.platform.save(env.engine.purchase(state, "stage-1", 0));
    assert.equal(
      JSON.parse(env.store.local["collector-vault-v1"]).coins,
      14000,
    );
  });
  await test("重复云档和损坏云档均保持原档", async () => {
    for (const duplicate of [true, false]) {
      const env = environment();
      const state = localState(env);
      env.store.local["collector-vault-v1"] = JSON.stringify(state);
      env.store.cloud = duplicate
        ? [record(state), record(state)]
        : [record({ ...state, reputation: state.reputation + 1 })];
      await env.platform.load();
      assert.equal(env.cloud.getStatus().kind, "error");
      await env.cloud.backup();
      assert.equal(
        env.store.calls.filter((call) =>
          ["add", "update"].includes(call.method),
        ).length,
        0,
      );
    }
  });
  await test("其他设备更新后禁止用旧进度覆盖", async () => {
    const env = environment();
    const initial = localState(env);
    env.store.local["collector-vault-v1"] = JSON.stringify(initial);
    env.store.cloud = [record(initial)];
    const state = await env.platform.load();
    const updated = env.engine.commission(state, 1800000000000);
    await env.platform.save(updated);
    env.store.cloud[0] = record(
      { ...initial, revision: initial.revision + 2 },
      "other-device-write",
    );
    assert.equal(await env.cloud.backup(), false);
    assert.equal(env.cloud.getStatus().kind, "conflict");
    assert.equal(
      env.store.calls.filter((call) => call.method === "update").length,
      0,
    );
  });
  await test("连续游玩仍按第一笔待备份修改的时限落云", async () => {
    const env = environment();
    let state = await env.platform.load();
    state = env.engine.purchase(state, "stage-1", 0);
    await env.platform.save(state);
    await env.tick(10000);
    state = env.engine.unseal(state);
    await env.platform.save(state);
    await env.tick(10000);
    state = env.engine.appraise(state);
    await env.platform.save(state);
    await env.tick(40000);
    assert.equal(
      env.store.calls.filter((call) => call.method === "add").length,
      1,
    );
    assert.equal(env.store.cloud[0].content.state.openCount, 1);
  });
  await test("排行榜只提交有效成绩并合并 30 秒内更新", async () => {
    const env = environment();
    await env.platform.load();
    await env.platform.submit(0);
    assert.equal(
      env.store.calls.filter((call) => call.method === "submit").length,
      0,
    );
    await env.platform.submit(5);
    await env.platform.submit(8);
    await env.platform.submit(12);
    assert.equal(
      env.store.calls.filter((call) => call.method === "submit").length,
      1,
    );
    await env.tick(30000);
    const requests = env.store.calls.filter((call) => call.method === "submit");
    assert.equal(requests.length, 2);
    assert.equal(requests[1].options.score, env.engine.rankScore(12));
  });
  await test("榜单结果缓存并在未授权时关闭入口", async () => {
    const env = environment();
    await env.platform.load();
    await env.platform.fetchRank();
    await env.platform.fetchRank();
    assert.equal(
      env.store.calls.filter((call) => call.method === "list").length,
      1,
    );
    env.store.settings.rankDenied = true;
    await assert.rejects(env.platform.submit(5));
    assert.equal(env.platform.canRank(), false);
  });
  await test("已存在但为空的本机档案保持原样并报告读取失败", async () => {
    const env = environment();
    env.store.local["collector-vault-v1"] = null;
    await assert.rejects(env.platform.load());
    assert.equal(env.store.local["collector-vault-v1"], null);
    assert.equal(env.store.cloud.length, 0);
  });
  await test("云档恢复的本机写入未确认时停止启动", async () => {
    const env = environment({ nativeWriteError: true });
    env.store.cloud = [record(localState(env))];
    await assert.rejects(
      env.platform.load(),
      (error) => error.localWriteUncertain === true,
    );
    assert.equal(env.store.cloud.length, 1);
  });
  await test("成绩提交没有有效响应时保持未同步状态", async () => {
    const env = environment();
    await env.platform.load();
    env.api.submitScore = async () => undefined;
    await assert.rejects(env.platform.submit(5));
    assert.equal(env.platform.isRankSynced(5), false);
  });
  await test("不完整的云档分页结果不会触发建档或覆盖", async () => {
    const env = environment();
    env.api.queryCloudStorage = async () => ({
      items: [],
      hasMore: true,
      nextCursor: "next",
    });
    await env.platform.load();
    assert.equal(env.cloud.getStatus().kind, "error");
    await env.cloud.backup();
    assert.equal(
      env.store.calls.filter((call) => ["add", "update"].includes(call.method))
        .length,
      0,
    );
  });
  await test("旧版云档迁移可核对在途写入，装饰领取换设备不重复", async () => {
    const env = environment();
    let legacy = env.engine.initialState();
    for (const roll of [0, 3000, 5500]) {
      legacy = env.engine.settle(
        env.engine.fastReveal(env.engine.purchase(legacy, "stage-1", roll)),
        true,
      );
    }
    legacy.profileId = "a".repeat(32);
    legacy.revision = 12;
    delete legacy.journal;
    env.store.cloud = [record(legacy, "old-operation")];
    env.store.local["collector-vault-v1"] = JSON.stringify(legacy);
    env.store.local["collector-vault-v1:cloud-attempt"] = JSON.stringify({
      operationId: "old-operation",
    });
    let loaded = await env.platform.load();
    assert.equal(env.cloud.getStatus().kind, "synced");
    assert.equal(loaded.journal.completedThemes["daily-trio"].source, "legacy");
    assert.equal(loaded.coins, legacy.coins);
    assert.equal(loaded.reputation, legacy.reputation);
    assert.equal(
      JSON.parse(env.store.local["collector-vault-v1:cloud-attempt"]),
      null,
    );
    loaded = env.engine.claimAchievement(loaded, "daily-theme");
    await env.platform.save(loaded);
    assert.equal(await env.cloud.backup(), true);
    const nextDevice = environment();
    nextDevice.store.cloud = clone(env.store.cloud);
    const restored = await nextDevice.platform.load();
    assert.equal(restored.journal.claimedAchievements[0], "daily-theme");
    assert.throws(() =>
      nextDevice.engine.claimAchievement(restored, "daily-theme"),
    );
    assert.equal(restored.coins, legacy.coins);
  });
  const report = {
    passed: true,
    count: outcomes.length,
    realHostValidated: false,
    cases: outcomes,
  };
  fs.writeFileSync(
    path.join(root, "PLATFORM_VALIDATION.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log("All platform cases passed", outcomes.length);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
