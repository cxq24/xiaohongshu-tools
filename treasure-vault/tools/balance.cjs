const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const context = vm.createContext({});
vm.runInContext(
  fs.readFileSync(path.join(root, "build/catalog.js"), "utf8"),
  context,
);
vm.runInContext(
  fs.readFileSync(path.join(root, "build/engine.js"), "utf8"),
  context,
);
const catalog = context.TreasureCatalog;
const engine = context.TreasureEngine;
const lines = [
  "# 物品与概率配置表 · 0.4.0",
  "",
  "由 `build/catalog.js` 生成。修改配置后运行 `node tools/balance.cjs`。",
  "",
  "金额均为游戏金币。每箱独立抽取一件物品，概率只由箱子所在区域决定。所有普通款和隐藏款均列在表内。",
  "",
];
const metrics = [];
assert.equal(new Set(catalog.items.map((item) => item.id)).size, 48);
for (const stage of catalog.stages) {
  const items = catalog.items.filter((item) => item.stageId === stage.id);
  assert.equal(items.length, 8);
  assert.equal(
    items.reduce((sum, item) => sum + item.weight, 0),
    catalog.randomRange,
  );
  const actual = new Map(items.map((item) => [item.id, 0]));
  for (let roll = 0; roll < catalog.randomRange; roll += 1) {
    const item = engine.pick(stage.id, roll);
    actual.set(item.id, actual.get(item.id) + 1);
  }
  for (const item of items) assert.equal(actual.get(item.id), item.weight);
  const expectedValue =
    items.reduce((sum, item) => sum + item.weight * item.value, 0) /
    catalog.randomRange;
  const expectedRep =
    items.reduce((sum, item) => sum + item.weight * item.reputation, 0) /
    catalog.randomRange;
  const positiveChance =
    items
      .filter((item) => item.value > stage.cost)
      .reduce((sum, item) => sum + item.weight, 0) / 100;
  metrics.push({
    stage: stage.name,
    cost: stage.cost,
    expectedValue,
    returnRatio: expectedValue / stage.cost,
    expectedReputation: expectedRep,
    profitChancePercent: positiveChance,
  });
  lines.push(
    `## ${stage.name}`,
    "",
    `箱价 ${stage.cost.toLocaleString("en-US")}。${engine.isPlayable(stage.id) ? "本轮已开放。" : "本轮仅图鉴预览，后续开放。"} 配置解锁需累计鉴定 ${stage.requiredOpens} 件、声望 ${stage.requiredReputation}，两个条件同时满足。首次解锁补给 ${stage.unlockCoins.toLocaleString("en-US")} 金币。`,
    "",
    "| 物品 | 品级 | 概率 | 出售价 | 声望 | 外观与辨认特征 |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const item of items) {
    lines.push(
      `| ${item.name} | ${item.rarity} | ${(item.weight / 100).toFixed(2)}% | ${item.value.toLocaleString("en-US")} | ${item.reputation.toLocaleString("en-US")} | ${item.visual} |`,
    );
  }
  lines.push(
    "",
    `单箱平均回收 ${expectedValue.toLocaleString("en-US")} 金币，回收率 ${((expectedValue / stage.cost) * 100).toFixed(1)}%，平均声望 ${expectedRep}。`,
    "",
  );
}

// 验证最坏运气也能靠公共补给继续推进，解锁不会被单次大奖绕过。
let state = engine.initialState();
assert.equal(engine.validate(state), true);
for (const stage of catalog.stages.slice(1)) {
  assert.throws(() => engine.purchase(state, stage.id, 9999));
}
state = engine.purchase(state, catalog.stages[0].id, 9999);
const paid = state.coins;
assert.equal(engine.validate(JSON.parse(JSON.stringify(state))), true);
assert.throws(() => engine.purchase(state, catalog.stages[0].id, 0));
state = engine.unseal(state);
state = engine.appraise(state);
assert.equal(state.coins, paid);
assert.equal(engine.unlocked(state, catalog.stages[1]), false);
assert.throws(() => engine.appraise(state));
const reputation = state.reputation;
state = engine.settle(state, true);
assert.equal(state.reputation, reputation);
assert.throws(() => engine.settle(state, true));

let randomCalls = 0;
context.window = {
  crypto: {
    getRandomValues(buffer) {
      buffer[0] = randomCalls === 0 ? 4294967295 : 9999;
      randomCalls += 1;
      return buffer;
    },
  },
};
assert.equal(engine.randomRoll(), 9999);
assert.equal(randomCalls, 2, "尾部随机值必须拒绝采样");

let unlucky = engine.initialState();
let unluckyClock = 0;
for (let draw = 0; draw < 300; draw += 1) {
  const stage = catalog.stages
    .filter(
      (entry) => engine.isPlayable(entry.id) && engine.unlocked(unlucky, entry),
    )
    .pop();
  if (unlucky.coins < stage.cost) {
    unluckyClock = Math.max(unluckyClock, unlucky.commissionReadyAt);
    unlucky = engine.commission(unlucky, unluckyClock);
  }
  unlucky = engine.purchase(unlucky, stage.id, 0);
  unlucky = engine.unseal(unlucky);
  unlucky = engine.appraise(unlucky);
  unlucky = engine.settle(unlucky, true);
}
assert.ok(
  unlucky.openCount === 300 && unlucky.coins >= 0,
  "持续最低结果也能借助公共补给持续游玩首区",
);

let randomState = 20261206;
function seededRandom() {
  randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
  return randomState / 4294967296;
}
const players = 1000;
const simulations = [];
for (let player = 0; player < players; player += 1) {
  let progress = engine.initialState();
  const unlocks = {};
  let themeAt = null;
  let now = 0;
  for (let draw = 0; draw < 300; draw += 1) {
    const stage = catalog.stages
      .filter(
        (entry) =>
          engine.isPlayable(entry.id) && engine.unlocked(progress, entry),
      )
      .pop();
    if (progress.coins < stage.cost) {
      now = Math.max(now, progress.commissionReadyAt);
      progress = engine.commission(progress, now);
    }
    const roll = Math.floor(seededRandom() * catalog.randomRange);
    progress = engine.purchase(progress, stage.id, roll);
    progress = engine.unseal(progress);
    progress = engine.appraise(progress);
    const currentItem = progress.pending.itemId;
    progress = engine.settle(
      progress,
      progress.inventory[currentItem].stock > 1,
    );
    if (themeAt === null && engine.themeStatus(progress, "daily-trio").complete)
      themeAt = progress.openCount;
    assert.equal(engine.validate(progress), true);
    for (const next of catalog.stages) {
      if (engine.unlocked(progress, next) && unlocks[next.id] === undefined)
        unlocks[next.id] = progress.openCount;
    }
    now += 10000;
  }
  simulations.push({
    unlocks,
    commissions: progress.commissionCount,
    coins: progress.coins,
    reputation: progress.reputation,
    themeAt,
  });
}

function quantile(values, proportion) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * proportion)];
}
const result = {
  seed: 20261206,
  players,
  drawsPerPlayer: 300,
  exactRandomBucketsChecked: 60000,
  policy:
    "只购买本轮开放的街角旧物；每种留一件，其余立即出售；资金不足使用公共免费补给，按冷却推进模拟时钟。",
  stages: metrics,
  playableStageIds: catalog.playableStageIds,
  historicalThemeCompletion: {
    players: simulations.filter((player) => player.themeAt !== null).length,
    by10: simulations.filter(
      (player) => player.themeAt !== null && player.themeAt <= 10,
    ).length,
    by20: simulations.filter(
      (player) => player.themeAt !== null && player.themeAt <= 20,
    ).length,
    medianBoxes: quantile(
      simulations
        .filter((player) => player.themeAt !== null)
        .map((player) => player.themeAt),
      0.5,
    ),
    p90Boxes: quantile(
      simulations
        .filter((player) => player.themeAt !== null)
        .map((player) => player.themeAt),
      0.9,
    ),
  },
  commissionMedian: quantile(
    simulations.map((player) => player.commissions),
    0.5,
  ),
  commissionP90: quantile(
    simulations.map((player) => player.commissions),
    0.9,
  ),
};
fs.writeFileSync(path.join(root, "ITEMS.md"), lines.join("\n"));
fs.writeFileSync(
  path.join(root, "BALANCE.json"),
  JSON.stringify(result, null, 2) + "\n",
);
console.log(JSON.stringify(result, null, 2));
