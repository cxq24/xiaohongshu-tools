/* 数值和状态转换独立于页面、宿主和动画。 */
var TreasureEngine = (function () {
  "use strict";
  var catalog = TreasureCatalog;

  function itemById(id) {
    return catalog.items.find(function (item) {
      return item.id === id;
    });
  }

  function stageById(id) {
    return catalog.stages.find(function (stage) {
      return stage.id === id;
    });
  }

  function unlocked(state, stage) {
    return (
      state.openCount >= stage.requiredOpens &&
      state.reputation >= stage.requiredReputation
    );
  }

  function initialState() {
    return {
      schemaVersion: 1,
      catalogVersion: catalog.version,
      coins: catalog.initialCoins,
      reputation: 0,
      openCount: 0,
      inventory: {},
      pending: null,
      claimedUnlocks: [],
      commissionReadyAt: 0,
      commissionCount: 0,
      history: [],
    };
  }

  function clone(state) {
    return JSON.parse(JSON.stringify(state));
  }

  function validate(state) {
    if (
      !state ||
      state.schemaVersion !== 1 ||
      state.catalogVersion !== catalog.version
    )
      return false;
    if (
      state.profileId !== undefined &&
      (typeof state.profileId !== "string" ||
        !/^[a-f0-9]{32}$/.test(state.profileId))
    )
      return false;
    if (
      state.revision !== undefined &&
      (!Number.isSafeInteger(state.revision) || state.revision < 0)
    )
      return false;
    var numbers = [
      "coins",
      "reputation",
      "openCount",
      "commissionReadyAt",
      "commissionCount",
    ];
    if (
      !numbers.every(function (key) {
        return Number.isSafeInteger(state[key]) && state[key] >= 0;
      })
    )
      return false;
    if (
      !state.inventory ||
      typeof state.inventory !== "object" ||
      Array.isArray(state.inventory)
    )
      return false;
    if (!Array.isArray(state.claimedUnlocks) || !Array.isArray(state.history))
      return false;
    if (
      new Set(state.claimedUnlocks).size !== state.claimedUnlocks.length ||
      state.history.length > 12
    )
      return false;
    if (
      state.claimedUnlocks.some(function (id) {
        return !stageById(id);
      })
    )
      return false;
    var total = 0;
    var totalReputation = 0;
    var valid = Object.keys(state.inventory).every(function (id) {
      var entry = state.inventory[id];
      if (
        !itemById(id) ||
        !entry ||
        !Number.isSafeInteger(entry.found) ||
        !Number.isSafeInteger(entry.stock)
      )
        return false;
      total += entry.found;
      totalReputation += itemById(id).reputation * entry.found;
      return entry.found > 0 && entry.stock >= 0 && entry.stock <= entry.found;
    });
    if (
      !valid ||
      total !== state.openCount ||
      totalReputation !== state.reputation
    )
      return false;
    if (
      state.history.some(function (id) {
        return !state.inventory[id];
      })
    )
      return false;
    if (
      state.claimedUnlocks.some(function (id) {
        return !unlocked(state, stageById(id));
      })
    )
      return false;
    if (state.pending) {
      var item = itemById(state.pending.itemId);
      if (!item || item.stageId !== state.pending.stageId) return false;
      if (["sealed", "dust", "revealed"].indexOf(state.pending.phase) === -1)
        return false;
      if (
        state.pending.phase === "revealed" &&
        (!state.inventory[item.id] || state.inventory[item.id].stock < 1)
      )
        return false;
      if (!unlocked(state, stageById(item.stageId))) return false;
    }
    return true;
  }

  function pick(stageId, roll) {
    if (!Number.isInteger(roll) || roll < 0 || roll >= catalog.randomRange)
      throw new Error("随机数超出范围");
    var pool = catalog.items.filter(function (item) {
      return item.stageId === stageId;
    });
    var threshold = 0;
    for (var i = 0; i < pool.length; i += 1) {
      threshold += pool[i].weight;
      if (roll < threshold) return pool[i];
    }
    throw new Error("物品池配置不完整");
  }

  function randomRoll() {
    if (!window.crypto || typeof window.crypto.getRandomValues !== "function") {
      throw new Error("当前环境缺少安全随机能力，请在支持的环境重试");
    }
    var buffer = new Uint32Array(1);
    var limit =
      Math.floor(4294967296 / catalog.randomRange) * catalog.randomRange;
    do {
      window.crypto.getRandomValues(buffer);
    } while (buffer[0] >= limit);
    return buffer[0] % catalog.randomRange;
  }

  function purchase(state, stageId, roll) {
    var stage = stageById(stageId);
    if (!stage || !unlocked(state, stage))
      throw new Error("这个收藏区域尚未解锁");
    if (state.pending) throw new Error("先完成当前箱子的鉴定");
    if (state.coins < stage.cost)
      throw new Error("金币不足，可出售藏品或完成整理委托");
    var item = pick(stageId, roll);
    var next = clone(state);
    next.coins -= stage.cost;
    next.pending = { itemId: item.id, stageId: stageId, phase: "sealed" };
    return next;
  }

  function unseal(state) {
    if (!state.pending || state.pending.phase !== "sealed")
      throw new Error("箱子已经拆封");
    var next = clone(state);
    next.pending.phase = "dust";
    return next;
  }

  function appraise(state) {
    if (!state.pending || state.pending.phase !== "dust")
      throw new Error("先拆开封条");
    var next = clone(state);
    var item = itemById(next.pending.itemId);
    var entry = next.inventory[item.id] || { found: 0, stock: 0 };
    entry.found += 1;
    entry.stock += 1;
    next.inventory[item.id] = entry;
    next.openCount += 1;
    next.reputation += item.reputation;
    next.pending.phase = "revealed";
    next.history.unshift(item.id);
    next.history = next.history.slice(0, 12);
    catalog.stages.forEach(function (stage) {
      if (
        unlocked(next, stage) &&
        next.claimedUnlocks.indexOf(stage.id) === -1
      ) {
        next.claimedUnlocks.push(stage.id);
        next.coins += stage.unlockCoins;
      }
    });
    return next;
  }

  function settle(state, sell) {
    if (!state.pending || state.pending.phase !== "revealed")
      throw new Error("先完成鉴定");
    var next = clone(state);
    var item = itemById(next.pending.itemId);
    if (sell) {
      next.inventory[item.id].stock -= 1;
      next.coins += item.value;
    }
    next.pending = null;
    return next;
  }

  function sellInventory(state, id) {
    if (state.pending) throw new Error("先收好当前藏品");
    if (!state.inventory[id] || !state.inventory[id].stock)
      throw new Error("没有可出售的这件藏品");
    var next = clone(state);
    next.inventory[id].stock -= 1;
    next.coins += itemById(id).value;
    return next;
  }

  function commission(state, now) {
    if (state.pending) throw new Error("先完成当前箱子的鉴定");
    if (now < state.commissionReadyAt) throw new Error("整理委托还未恢复");
    var stage = catalog.stages
      .filter(function (entry) {
        return unlocked(state, entry);
      })
      .pop();
    var next = clone(state);
    next.coins += stage.cost * catalog.commissionRewardMultiplier;
    next.commissionCount += 1;
    next.commissionReadyAt = now + catalog.commissionSeconds * 1000;
    return next;
  }

  function rankScore(reputation) {
    return 10000 * Math.log(1 + reputation);
  }

  return {
    initialState: initialState,
    validate: validate,
    unlocked: unlocked,
    itemById: itemById,
    stageById: stageById,
    pick: pick,
    randomRoll: randomRoll,
    purchase: purchase,
    unseal: unseal,
    appraise: appraise,
    settle: settle,
    sellInventory: sellInventory,
    commission: commission,
    rankScore: rankScore,
  };
})();
