const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const root = path.resolve(__dirname, "..");
const context = vm.createContext({
  window: { crypto: webcrypto },
  Uint32Array,
});
for (const file of ["catalog.js", "engine.js"])
  vm.runInContext(
    fs.readFileSync(path.join(root, "build", file), "utf8"),
    context,
  );
const engine = context.TreasureEngine;
const catalog = context.TreasureCatalog;
const outcomes = [];
const clone = (value) => JSON.parse(JSON.stringify(value));
function test(name, run) {
  run();
  outcomes.push({ name, passed: true });
  console.log("PASS", name);
}
function draw(state, roll, sell = false, manual = false) {
  state = engine.purchase(state, "stage-1", roll);
  state = engine.unseal(state);
  if (manual)
    state = engine.saveCleaning(state, {
      mask: new Array(4096).fill(0),
      sleeve: 1,
      clueFound: true,
    });
  state = engine.appraise(state, manual);
  return engine.settle(state, sell);
}
function trio() {
  let state = engine.initialState();
  for (const roll of [0, 3000, 5500]) state = draw(state, roll);
  return state;
}

test("主题图鉴按历史发现完成，实物陈列按库存计算", () => {
  let state = trio();
  assert.equal(engine.themeStatus(state, "daily-trio").complete, true);
  assert.equal(engine.themeStatus(state, "daily-trio").placed.length, 0);
  state = engine.toggleExhibit(state, "daily-trio");
  assert.equal(engine.themeStatus(state, "daily-trio").placed.length, 3);
  assert.ok(state.journal.completedAchievements["first-display"]);
  const preview = engine.salePreview(state, [{ id: "item-1-1", quantity: 1 }]);
  assert.equal(preview.affected[0], "daily-trio");
  assert.throws(() => engine.sellInventory(state, "item-1-1"));
  state = engine.sellInventory(state, "item-1-1", true);
  assert.equal(engine.themeStatus(state, "daily-trio").placed.length, 2);
  assert.equal(engine.themeStatus(state, "daily-trio").complete, true);
  assert.ok(state.journal.completedThemes["daily-trio"]);
  assert.ok(state.journal.completedAchievements["first-display"]);
  assert.equal(engine.validate(state), true);
});
test("普通物品补齐主题后产生结果用途反馈", () => {
  let state = draw(draw(engine.initialState(), 0), 3000);
  state = engine.purchase(state, "stage-1", 5500);
  state = engine.unseal(state);
  state = engine.appraise(state);
  assert.equal(state.pending.result.first, true);
  assert.equal(state.pending.result.goalId, "daily-trio");
  assert.equal(state.pending.result.completedThemes[0], "daily-trio");
  assert.equal(state.journal.completedThemes["daily-trio"].atOpen, 3);
});
test("主题奖励只收录一次，金币声望无额外增加", () => {
  let state = trio();
  const coins = state.coins,
    reputation = state.reputation;
  state = engine.claimAchievement(state, "daily-theme");
  assert.equal(state.journal.settings.title, "街角拾光者");
  assert.equal(state.coins, coins);
  assert.equal(state.reputation, reputation);
  assert.throws(() => engine.claimAchievement(state, "daily-theme"));
  assert.equal(engine.migrate(state).journal.claimedAchievements.length, 1);
});
test("保护一件后可出售重复件，最后一件受到保护", () => {
  let state = draw(draw(engine.initialState(), 0), 0);
  state = engine.protect(state, "item-1-1", true);
  state = engine.sellInventory(state, "item-1-1");
  assert.equal(state.inventory["item-1-1"].stock, 1);
  assert.throws(() => engine.sellInventory(state, "item-1-1"));
  state = engine.protect(state, "item-1-1", false);
  state = engine.sellInventory(state, "item-1-1");
  assert.equal(state.inventory["item-1-1"].stock, 0);
  assert.equal(state.inventory["item-1-1"].found, 2);
});
test("批量出售留下一件并遵守保护与展位数量", () => {
  let state = trio();
  state = engine.toggleExhibit(state, "daily-trio");
  state = engine.protect(state, "item-1-1", true);
  for (const roll of [0, 0, 3000, 5500]) state = draw(state, roll);
  const preview = engine.duplicateSalePlan(state);
  const before = state.coins,
    reputation = state.reputation;
  assert.equal(
    preview.items.reduce((sum, item) => sum + item.quantity, 0),
    4,
  );
  state = engine.sellDuplicates(state, preview);
  for (const id of ["item-1-1", "item-1-2", "item-1-3"])
    assert.equal(state.inventory[id].stock, 1);
  assert.equal(engine.themeStatus(state, "daily-trio").placed.length, 3);
  assert.equal(state.coins, before + preview.total);
  assert.equal(state.reputation, reputation);
  assert.throws(() => engine.sellDuplicates(state, preview));
});
test("出售确认清单与库存变化不一致时停止结算", () => {
  let state = draw(draw(engine.initialState(), 0), 0);
  const plan = engine.duplicateSalePlan(state);
  state = engine.sellInventory(state, "item-1-1");
  assert.throws(() => engine.sellDuplicates(state, plan));
});
test("结果去向结算一次并生成可恢复的进展回执", () => {
  let state = engine.purchase(engine.initialState(), "stage-1", 0);
  state = engine.unseal(state);
  state = engine.appraise(state);
  const reputation = state.reputation;
  state = engine.settle(state, false);
  assert.equal(state.pending, null);
  assert.equal(state.journal.receipt.acknowledged, false);
  assert.equal(engine.migrate(clone(state)).journal.receipt.itemId, "item-1-1");
  assert.throws(() => engine.settle(state, true));
  state = engine.acknowledgeReceipt(state);
  assert.equal(state.reputation, reputation);
  assert.equal(state.journal.receipt.acknowledged, true);
});
test("两种操作真实完成后分别记录互动成就", () => {
  let dust = draw(engine.initialState(), 0, false, true);
  assert.equal(dust.journal.events.cleaned, true);
  assert.equal(dust.journal.events.sleeve, false);
  let sleeve = draw(engine.initialState(), 5500, false, true);
  assert.equal(sleeve.journal.events.sleeve, true);
  assert.equal(sleeve.journal.events.cleaned, false);
  let fast = engine.purchase(engine.initialState(), "stage-1", 0);
  fast = engine.fastReveal(fast);
  assert.equal(fast.journal.events.cleaned, false);
});
test("清理状态、观察细节和纸套进度可保存再恢复", () => {
  let state = engine.purchase(engine.initialState(), "stage-1", 0);
  state = engine.unseal(state);
  const mask = new Array(4096).fill(255);
  mask[0] = 0;
  mask[1] = 90;
  state = engine.saveCleaning(state, { mask, sleeve: 0, clueFound: true });
  const loaded = engine.migrate(clone(state));
  assert.equal(loaded.pending.cleaning.mask[1], 90);
  assert.equal(loaded.pending.cleaning.clueFound, true);
  assert.equal(loaded.coins, 14000);
  assert.equal(loaded.openCount, 0);
  assert.throws(() => engine.purchase(loaded, "stage-1", 9999));
});
test("旧档补算成就保留金币、库存、声望与奖励领取状态", () => {
  let old = trio();
  delete old.journal;
  const financial = clone({
    coins: old.coins,
    inventory: old.inventory,
    reputation: old.reputation,
    openCount: old.openCount,
  });
  const migrated = engine.migrate(old);
  assert.equal(
    migrated.journal.completedAchievements["daily-theme"].source,
    "legacy",
  );
  assert.deepEqual(
    clone({
      coins: migrated.coins,
      inventory: migrated.inventory,
      reputation: migrated.reputation,
      openCount: migrated.openCount,
    }),
    financial,
  );
  const claimed = engine.claimAchievement(migrated, "daily-theme");
  assert.equal(
    engine.migrate(claimed).journal.claimedAchievements[0],
    "daily-theme",
  );
});
test("当前新购买只开放街角，旧的高级箱子仍可继续鉴定", () => {
  let old = {
    schemaVersion: 1,
    catalogVersion: 1,
    coins: 55000,
    reputation: 120,
    openCount: 15,
    inventory: { "item-1-2": { found: 15, stock: 1 } },
    pending: { itemId: "item-2-8", stageId: "stage-2", phase: "dust" },
    claimedUnlocks: ["stage-1", "stage-2"],
    commissionReadyAt: 0,
    commissionCount: 0,
    history: ["item-1-2"],
  };
  assert.equal(engine.validate(old), true);
  let state = engine.migrate(old);
  state = engine.appraise(state);
  state = engine.settle(state, false);
  assert.equal(state.inventory["item-2-8"].stock, 1);
  assert.throws(() => engine.purchase(state, "stage-2", 0));
  const coins = state.coins;
  state = engine.commission(state, 1800000000000);
  assert.equal(state.coins - coins, 2000);
});
test("重复物品的保护也适用于当前结果出售", () => {
  let state = draw(engine.initialState(), 0);
  state = engine.protect(state, "item-1-1", true);
  state = engine.purchase(state, "stage-1", 0);
  state = engine.fastReveal(state);
  state = engine.settle(state, true);
  assert.equal(state.inventory["item-1-1"].stock, 1);
});
test("鉴定新物品补入展位后，出售必须确认陈列影响", () => {
  let state = draw(engine.initialState(), 0);
  state = engine.toggleExhibit(state, "daily-trio");
  state = engine.purchase(state, "stage-1", 5500);
  state = engine.fastReveal(state);
  assert.throws(() => engine.settle(state, true));
  state = engine.settle(state, true, true);
  assert.equal(state.inventory["item-1-3"].stock, 0);
  assert.equal(engine.themeStatus(state, "daily-trio").placed.length, 1);
  assert.equal(state.journal.receipt.action, "sold");
});
test("切换主题不改变同一区域的随机映射", () => {
  const original = engine.initialState();
  const changed = engine.selectTheme(original, "clockwork-duo");
  for (const roll of [0, 2999, 3000, 5500, 9999])
    assert.equal(
      engine.purchase(original, "stage-1", roll).pending.itemId,
      engine.purchase(changed, "stage-1", roll).pending.itemId,
    );
});
test("所有主题与观察点配置引用真实物品且坐标合法", () => {
  for (const theme of catalog.themes) {
    assert.ok(theme.itemIds.every((id) => engine.itemById(id)));
    assert.equal(new Set(theme.itemIds).size, theme.itemIds.length);
  }
  const pool = catalog.items.filter((item) => item.stageId === "stage-1");
  assert.equal(pool.length, 8);
  assert.equal(new Set(pool.map((item) => item.interaction.type)).size, 2);
  for (const item of pool) {
    const clue = item.interaction.clue;
    assert.ok(
      clue.x > 0 && clue.x < 1 && clue.y > 0 && clue.y < 1 && clue.label,
    );
  }
});
test("清理中的快照总量低于云存储 64KB 上限", () => {
  let state = engine.purchase(engine.initialState(), "stage-1", 0);
  state = engine.unseal(state);
  state = engine.saveCleaning(state, {
    mask: new Array(4096).fill(255),
    sleeve: 0,
    clueFound: false,
  });
  assert.ok(
    Buffer.byteLength(JSON.stringify({ formatVersion: 1, state }), "utf8") <
      65536,
  );
});
const report = { passed: true, count: outcomes.length, cases: outcomes };
fs.writeFileSync(
  path.join(root, "GAMEPLAY_VALIDATION.json"),
  JSON.stringify(report, null, 2) + "\n",
);
console.log("All gameplay cases passed", outcomes.length);
