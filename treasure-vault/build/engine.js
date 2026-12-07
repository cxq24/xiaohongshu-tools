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
      journal: defaultJournal(),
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
    if (state.journal && !validateJournal(state)) return false;
    if (state.pending && state.pending.cleaning) {
      var cleaning = state.pending.cleaning;
      if (
        !Array.isArray(cleaning.mask) ||
        [0, 4096].indexOf(cleaning.mask.length) === -1 ||
        cleaning.mask.some(function (value) {
          return !Number.isInteger(value) || value < 0 || value > 255;
        }) ||
        typeof cleaning.clueFound !== "boolean" ||
        !Number.isFinite(cleaning.sleeve) ||
        cleaning.sleeve < 0 ||
        cleaning.sleeve > 1
      )
        return false;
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
    if (!isPlayable(stageId))
      throw new Error("本轮先体验街角旧物，其他区域稍后开放");
    if (state.pending) throw new Error("先完成当前箱子的鉴定");
    if (state.coins < stage.cost)
      throw new Error("金币不足，可出售藏品或完成整理委托");
    var item = pick(stageId, roll);
    var next = migrate(state);
    next.journal.receipt = null;
    next.coins -= stage.cost;
    next.pending = {
      itemId: item.id,
      stageId: stageId,
      phase: "sealed",
      goalId: next.journal.targetTheme,
      operation: interaction(item).type,
      cleaning: { mask: [], sleeve: 0, clueFound: false },
    };
    return next;
  }

  function unseal(state) {
    if (!state.pending || state.pending.phase !== "sealed")
      throw new Error("箱子已经拆封");
    var next = migrate(state);
    next.pending.phase = "dust";
    next.journal.events.unsealed = true;
    recordProgress(next);
    return next;
  }

  function appraise(state, manual) {
    if (!state.pending || state.pending.phase !== "dust")
      throw new Error("先拆开封条");
    var next = migrate(state);
    var item = itemById(next.pending.itemId);
    var first = !next.inventory[item.id];
    var previousStock = next.inventory[item.id]
      ? next.inventory[item.id].stock
      : 0;
    var completedBefore = Object.keys(next.journal.completedThemes);
    var entry = next.inventory[item.id] || { found: 0, stock: 0 };
    entry.found += 1;
    entry.stock += 1;
    next.inventory[item.id] = entry;
    next.openCount += 1;
    next.reputation += item.reputation;
    next.pending.phase = "revealed";
    if (manual && next.pending.cleaning.clueFound)
      next.journal.events[
        next.pending.operation === "sleeve" ? "sleeve" : "cleaned"
      ] = true;
    next.pending.result = {
      first: first,
      previousStock: previousStock,
      goalId: next.pending.goalId,
      completedThemes: [],
    };
    next.history.unshift(item.id);
    next.history = next.history.slice(0, 12);
    catalog.stages.forEach(function (stage) {
      if (
        isPlayable(stage.id) &&
        unlocked(next, stage) &&
        next.claimedUnlocks.indexOf(stage.id) === -1
      ) {
        next.claimedUnlocks.push(stage.id);
        next.coins += stage.unlockCoins;
      }
    });
    recordProgress(next);
    next.pending.result.completedThemes = Object.keys(
      next.journal.completedThemes,
    ).filter(function (id) {
      return completedBefore.indexOf(id) === -1;
    });
    return next;
  }

  function settle(state, sell, allowDisplay) {
    if (!state.pending || state.pending.phase !== "revealed")
      throw new Error("先完成鉴定");
    var next = migrate(state);
    var item = itemById(next.pending.itemId);
    if (sell) {
      ensureSale(next, [{ id: item.id, quantity: 1 }], !!allowDisplay);
      next.inventory[item.id].stock -= 1;
      next.coins += item.value;
    }
    next.journal.receipt = {
      itemId: item.id,
      result: next.pending.result,
      action: sell ? "sold" : "kept",
      acknowledged: false,
      atOpen: next.openCount,
    };
    next.pending = null;
    recordProgress(next);
    return next;
  }

  function sellInventory(state, id, allowDisplay) {
    if (state.pending) throw new Error("先收好当前藏品");
    if (!state.inventory[id] || !state.inventory[id].stock)
      throw new Error("没有可出售的这件藏品");
    var next = migrate(state);
    ensureSale(next, [{ id: id, quantity: 1 }], !!allowDisplay);
    next.inventory[id].stock -= 1;
    next.coins += itemById(id).value;
    recordProgress(next);
    return next;
  }

  function commission(state, now) {
    if (state.pending) throw new Error("先完成当前箱子的鉴定");
    if (now < state.commissionReadyAt) throw new Error("整理委托还未恢复");
    var stage = catalog.stages
      .filter(function (entry) {
        return isPlayable(entry.id) && unlocked(state, entry);
      })
      .pop();
    var next = migrate(state);
    next.coins += stage.cost * catalog.commissionRewardMultiplier;
    next.commissionCount += 1;
    next.commissionReadyAt = now + catalog.commissionSeconds * 1000;
    return next;
  }

  function rankScore(reputation) {
    return 10000 * Math.log(1 + reputation);
  }

  function isPlayable(id) {
    return catalog.playableStageIds.indexOf(id) !== -1;
  }

  function themeById(id) {
    return catalog.themes.find(function (theme) {
      return theme.id === id;
    });
  }

  function interaction(item) {
    return (
      item.interaction || {
        type: "dust",
        clue: {
          x: 0.5,
          y: 0.5,
          radius: 0.09,
          text: "看见了藏品的表面纹理",
          label: "物品纹理",
        },
      }
    );
  }

  function defaultJournal() {
    return {
      version: 1,
      targetTheme: catalog.themes[0].id,
      protectedItems: {},
      exhibitions: [],
      completedThemes: {},
      completedAchievements: {},
      claimedAchievements: [],
      events: {
        unsealed: false,
        cleaned: false,
        sleeve: false,
        displayCompleted: false,
      },
      settings: {
        quick: false,
        sound: false,
        title: "新来的藏家",
        backdrop: "paper",
      },
      receipt: null,
      ui: {},
    };
  }

  function validateJournal(state) {
    var journal = state.journal;
    if (
      journal.version !== 1 ||
      (journal.targetTheme !== null && !themeById(journal.targetTheme))
    )
      return false;
    if (
      !journal.protectedItems ||
      Array.isArray(journal.protectedItems) ||
      typeof journal.protectedItems !== "object"
    )
      return false;
    if (
      !Object.keys(journal.protectedItems).every(function (id) {
        var count = journal.protectedItems[id];
        return (
          itemById(id) &&
          Number.isInteger(count) &&
          count > 0 &&
          state.inventory[id] &&
          count <= state.inventory[id].stock
        );
      })
    )
      return false;
    if (
      !Array.isArray(journal.exhibitions) ||
      new Set(journal.exhibitions).size !== journal.exhibitions.length ||
      journal.exhibitions.some(function (id) {
        return !themeById(id);
      })
    )
      return false;
    var maps = [journal.completedThemes, journal.completedAchievements];
    if (
      !maps.every(function (map) {
        return map && typeof map === "object" && !Array.isArray(map);
      })
    )
      return false;
    if (
      !Object.keys(journal.completedThemes).every(function (id) {
        return (
          themeById(id) &&
          themeById(id).itemIds.every(function (itemId) {
            return !!state.inventory[itemId];
          })
        );
      })
    )
      return false;
    if (
      !Object.keys(journal.completedAchievements).every(function (id) {
        return catalog.achievements.some(function (entry) {
          return entry.id === id;
        });
      })
    )
      return false;
    if (
      !maps.every(function (map) {
        return Object.keys(map).every(function (id) {
          var entry = map[id];
          return (
            entry &&
            Number.isSafeInteger(entry.atOpen) &&
            entry.atOpen >= 0 &&
            entry.atOpen <= state.openCount &&
            ["play", "legacy"].indexOf(entry.source) !== -1
          );
        });
      })
    )
      return false;
    if (
      !Array.isArray(journal.claimedAchievements) ||
      new Set(journal.claimedAchievements).size !==
        journal.claimedAchievements.length ||
      journal.claimedAchievements.some(function (id) {
        return !journal.completedAchievements[id];
      })
    )
      return false;
    if (
      !journal.events ||
      !["unsealed", "cleaned", "sleeve", "displayCompleted"].every(
        function (key) {
          return typeof journal.events[key] === "boolean";
        },
      )
    )
      return false;
    if (
      !journal.settings ||
      typeof journal.settings.quick !== "boolean" ||
      typeof journal.settings.sound !== "boolean" ||
      typeof journal.settings.title !== "string" ||
      ["paper", "warm"].indexOf(journal.settings.backdrop) === -1
    )
      return false;
    if (
      !journal.ui ||
      typeof journal.ui !== "object" ||
      Array.isArray(journal.ui) ||
      JSON.stringify(journal.ui).length > 4096
    )
      return false;
    if (
      journal.receipt &&
      (!itemById(journal.receipt.itemId) ||
        ["kept", "sold"].indexOf(journal.receipt.action) === -1 ||
        typeof journal.receipt.acknowledged !== "boolean" ||
        journal.receipt.atOpen !== state.openCount)
    )
      return false;
    return true;
  }

  function migrate(state) {
    if (!validate(state)) throw new Error("收藏档案未通过校验，已保留原档");
    var next = clone(state);
    var legacy = !next.journal;
    if (legacy) {
      next.journal = defaultJournal();
      next.journal.events.unsealed =
        next.openCount > 0 ||
        !!(next.pending && next.pending.phase !== "sealed");
    }
    if (next.pending) {
      var item = itemById(next.pending.itemId);
      if (!next.pending.operation)
        next.pending.operation = interaction(item).type;
      if (!next.pending.cleaning)
        next.pending.cleaning = { mask: [], sleeve: 0, clueFound: false };
      if (next.pending.goalId === undefined)
        next.pending.goalId = next.journal.targetTheme;
      if (next.pending.phase === "revealed" && !next.pending.result)
        next.pending.result = {
          first: next.inventory[item.id].found === 1,
          previousStock: Math.max(0, next.inventory[item.id].stock - 1),
          goalId: null,
          completedThemes: [],
        };
    }
    recordProgress(next, legacy ? "legacy" : "play");
    return next;
  }

  function allocations(state) {
    var reserved = {};
    var themes = {};
    state.journal.exhibitions.forEach(function (id) {
      themes[id] = [];
      themeById(id).itemIds.forEach(function (itemId) {
        var available = state.inventory[itemId]
          ? state.inventory[itemId].stock
          : 0;
        if (available > (reserved[itemId] || 0)) {
          reserved[itemId] = (reserved[itemId] || 0) + 1;
          themes[id].push(itemId);
        }
      });
    });
    return { reserved: reserved, themes: themes };
  }

  function themeStatus(state, id) {
    var theme = themeById(id);
    if (!theme) throw new Error("收藏主题不存在");
    var discovered = theme.itemIds.filter(function (itemId) {
      return !!state.inventory[itemId];
    });
    var held = theme.itemIds.filter(function (itemId) {
      return !!(state.inventory[itemId] && state.inventory[itemId].stock > 0);
    });
    var placed = allocations(state).themes[id] || [];
    return {
      discovered: discovered,
      held: held,
      placed: placed,
      missing: theme.itemIds.filter(function (itemId) {
        return discovered.indexOf(itemId) === -1;
      }),
      missingStock: theme.itemIds.filter(function (itemId) {
        return held.indexOf(itemId) === -1;
      }),
      complete: discovered.length === theme.itemIds.length,
      active: state.journal.exhibitions.indexOf(id) !== -1,
    };
  }

  function achievementValue(state, achievement) {
    var condition = achievement.condition;
    if (condition.type === "opens") return state.openCount;
    if (condition.type === "distinct")
      return Object.keys(state.inventory).filter(function (id) {
        return itemById(id).stageId === condition.stageId;
      }).length;
    if (condition.type === "theme")
      return state.journal.completedThemes[condition.themeId] ? 1 : 0;
    if (condition.type === "display")
      return state.journal.events.displayCompleted ? 1 : 0;
    if (condition.type === "event")
      return state.journal.events[condition.event] ? 1 : 0;
    if (condition.type === "hidden")
      return Object.keys(state.inventory).filter(function (id) {
        return itemById(id).hidden;
      }).length;
    if (condition.type === "regions") return state.claimedUnlocks.length;
    return 0;
  }

  function recordProgress(state, source) {
    var journal = state.journal;
    var origin = source || "play";
    catalog.themes.forEach(function (theme) {
      if (
        !journal.completedThemes[theme.id] &&
        theme.itemIds.every(function (id) {
          return !!state.inventory[id];
        })
      )
        journal.completedThemes[theme.id] = {
          atOpen: state.openCount,
          source: origin,
        };
    });
    var display = allocations(state);
    if (
      journal.exhibitions.some(function (id) {
        return display.themes[id].length === themeById(id).itemIds.length;
      })
    )
      journal.events.displayCompleted = true;
    catalog.achievements.forEach(function (entry) {
      if (
        !journal.completedAchievements[entry.id] &&
        achievementValue(state, entry) >= entry.condition.target
      )
        journal.completedAchievements[entry.id] = {
          atOpen: state.openCount,
          source: origin,
        };
    });
  }

  function saveCleaning(state, cleaning) {
    if (!state.pending || state.pending.phase !== "dust")
      throw new Error("当前没有待清理的藏品");
    var next = migrate(state);
    next.pending.cleaning = clone(cleaning);
    if (!validate(next)) throw new Error("清理状态未通过校验");
    return next;
  }

  function fastReveal(state) {
    if (!state.pending || state.pending.phase === "revealed")
      throw new Error("当前没有待鉴定的箱子");
    var next =
      state.pending.phase === "sealed" ? unseal(state) : migrate(state);
    return appraise(next, false);
  }

  function protect(state, id, on) {
    var next = migrate(state);
    if (!next.inventory[id] || next.inventory[id].stock < 1)
      throw new Error("先拥有这件藏品，才能设置保护");
    if (on) next.journal.protectedItems[id] = 1;
    else delete next.journal.protectedItems[id];
    return next;
  }

  function salePreview(state, items) {
    var after = clone(state);
    var total = 0;
    items.forEach(function (entry) {
      if (
        !itemById(entry.id) ||
        !Number.isInteger(entry.quantity) ||
        entry.quantity < 1 ||
        !after.inventory[entry.id] ||
        after.inventory[entry.id].stock < entry.quantity
      )
        throw new Error("出售数量已变化，请重新确认");
      after.inventory[entry.id].stock -= entry.quantity;
      total += itemById(entry.id).value * entry.quantity;
    });
    var before = allocations(state);
    var remaining = allocations(after);
    var affected = state.journal.exhibitions.filter(function (id) {
      return remaining.themes[id].length < before.themes[id].length;
    });
    return { items: clone(items), total: total, affected: affected };
  }

  function ensureSale(state, items, allowDisplay) {
    var preview = salePreview(state, items);
    preview.items.forEach(function (entry) {
      var minimum = state.journal.protectedItems[entry.id] || 0;
      if (state.inventory[entry.id].stock - entry.quantity < minimum)
        throw new Error("这件藏品已保护，出售时至少保留一件");
    });
    if (preview.affected.length && !allowDisplay)
      throw new Error("出售会移出当前陈列，请先确认展位变化");
    return preview;
  }

  function duplicateSalePlan(state) {
    if (state.pending) throw new Error("先处理当前箱子，再出售库存");
    var reserved = allocations(state).reserved;
    var items = Object.keys(state.inventory)
      .map(function (id) {
        return {
          id: id,
          quantity:
            state.inventory[id].stock -
            Math.max(
              1,
              state.journal.protectedItems[id] || 0,
              reserved[id] || 0,
            ),
        };
      })
      .filter(function (entry) {
        return entry.quantity > 0;
      });
    return salePreview(state, items);
  }

  function sellDuplicates(state, expected) {
    var next = migrate(state);
    var plan = duplicateSalePlan(next);
    if (!plan.items.length) throw new Error("当前没有多余库存");
    if (JSON.stringify(plan) !== JSON.stringify(expected))
      throw new Error("库存已变化，请重新查看出售清单");
    ensureSale(next, plan.items, false);
    plan.items.forEach(function (entry) {
      next.inventory[entry.id].stock -= entry.quantity;
    });
    next.coins += plan.total;
    recordProgress(next);
    return next;
  }

  function selectTheme(state, id) {
    if (id !== null && !themeById(id)) throw new Error("收藏主题不存在");
    var next = migrate(state);
    next.journal.targetTheme = id;
    return next;
  }

  function toggleExhibit(state, id) {
    if (state.pending) throw new Error("先处理当前箱子，再布置展台");
    var next = migrate(state);
    var status = themeStatus(next, id);
    if (status.active)
      next.journal.exhibitions = next.journal.exhibitions.filter(
        function (entry) {
          return entry !== id;
        },
      );
    else {
      if (!status.held.length)
        throw new Error("先留下一件主题藏品，再开始陈列");
      next.journal.exhibitions.push(id);
    }
    recordProgress(next);
    return next;
  }

  function claimAchievement(state, id) {
    var next = migrate(state);
    var achievement = catalog.achievements.find(function (entry) {
      return entry.id === id;
    });
    if (!achievement || !next.journal.completedAchievements[id])
      throw new Error("这份成就还未达成");
    if (next.journal.claimedAchievements.indexOf(id) !== -1)
      throw new Error("这份奖励已经收录");
    next.journal.claimedAchievements.push(id);
    if (achievement.reward.kind === "title")
      next.journal.settings.title = achievement.reward.value;
    if (achievement.reward.kind === "background")
      next.journal.settings.backdrop = achievement.reward.value;
    return next;
  }

  function updateSettings(state, options) {
    var next = migrate(state);
    if (options.quick !== undefined)
      next.journal.settings.quick = !!options.quick;
    if (options.sound !== undefined)
      next.journal.settings.sound = !!options.sound;
    return next;
  }

  function acknowledgeReceipt(state) {
    var next = migrate(state);
    if (next.journal.receipt) next.journal.receipt.acknowledged = true;
    return next;
  }

  function rememberUI(state, ui) {
    var next = migrate(state);
    next.journal.ui = clone(ui);
    if (!validate(next)) throw new Error("页面偏好格式异常");
    return next;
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
    migrate: migrate,
    isPlayable: isPlayable,
    themeById: themeById,
    interaction: interaction,
    allocations: allocations,
    themeStatus: themeStatus,
    achievementValue: achievementValue,
    saveCleaning: saveCleaning,
    fastReveal: fastReveal,
    protect: protect,
    salePreview: salePreview,
    duplicateSalePlan: duplicateSalePlan,
    sellDuplicates: sellDuplicates,
    selectTheme: selectTheme,
    toggleExhibit: toggleExhibit,
    claimAchievement: claimAchievement,
    updateSettings: updateSettings,
    acknowledgeReceipt: acknowledgeReceipt,
    rememberUI: rememberUI,
  };
})();
