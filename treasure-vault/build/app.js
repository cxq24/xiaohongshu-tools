(function () {
  "use strict";
  var catalog = TreasureCatalog;
  var engine = TreasureEngine;
  var platform = TreasurePlatform;
  var state = null;
  var busy = false;
  var frozen = false;
  var working = false;
  var ui = defaultUI();
  var uiTimer;
  var toastTimer;
  var rankRetryTimer;
  var previousFocus;
  var previousOverflow = "";
  var dialogOpen = false;
  var sheetStart = null;
  var sheetDistance = 0;
  var audioContext = null;
  var runtime = {
    key: null,
    mask: [],
    sleeve: 0,
    clueFound: false,
    touched: false,
    dirty: false,
    pointer: null,
    seal: 0,
  };
  var maskCanvas = document.createElement("canvas");
  maskCanvas.width = maskCanvas.height = 64;

  function el(id) {
    return document.getElementById(id);
  }
  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }
  function copy(value) {
    return JSON.parse(JSON.stringify(value));
  }
  function format(value) {
    return value.toLocaleString("zh-CN");
  }
  function short(value) {
    if (value >= 100000000)
      return (
        (value / 100000000).toFixed(2).replace(/0+$/, "").replace(/\.$/, "") +
        "亿"
      );
    if (value >= 10000)
      return (
        (value / 10000).toFixed(2).replace(/0+$/, "").replace(/\.$/, "") + "万"
      );
    return format(value);
  }
  function node(tag, text, className) {
    var element = document.createElement(tag);
    if (text !== undefined && text !== null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function button(text, className, callback, id) {
    var element = node("button", text, className);
    if (id) element.id = id;
    element.disabled = busy || frozen;
    element.onclick = callback;
    return element;
  }
  function art(item, className) {
    var element = node("div", null, "item-art " + (className || ""));
    element.style.backgroundPosition =
      (item.artColumn / 7) * 100 + "% " + (item.artRow / 5) * 100 + "%";
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", item.name);
    return element;
  }
  function message(text, error) {
    clearTimeout(toastTimer);
    el("toast").textContent = text;
    el("toast").className = "toast" + (error ? " error-toast" : "");
    el("toast").hidden = false;
    toastTimer = setTimeout(function () {
      el("toast").hidden = true;
    }, 3200);
  }
  function notice(text) {
    el("storage-notice").textContent = text || "";
    el("storage-notice").hidden = !text;
    el("storage-notice").classList.toggle("error", frozen);
  }
  function defaultUI() {
    return {
      view: "home",
      cabinetTab: "owned",
      minePanel: "overview",
      filters: {
        owned: { stage: "all", rarity: "all" },
        guide: { stage: "all", rarity: "all" },
      },
      positions: { home: 0, cabinet: 0, achievements: 0, mine: 0 },
      cabinetPositions: { owned: 0, guide: 0, themes: 0 },
    };
  }
  function restoreUI(value) {
    var result = defaultUI();
    if (!value || typeof value !== "object") return result;
    if (["home", "cabinet", "achievements", "mine"].indexOf(value.view) !== -1)
      result.view = value.view;
    if (["owned", "guide", "themes"].indexOf(value.cabinetTab) !== -1)
      result.cabinetTab = value.cabinetTab;
    if (
      ["overview", "supply", "cloud", "ranking", "settings"].indexOf(
        value.minePanel,
      ) !== -1
    )
      result.minePanel = value.minePanel;
    ["owned", "guide"].forEach(function (tab) {
      var filter = value.filters && value.filters[tab];
      if (!filter) return;
      if (filter.stage === "all" || engine.stageById(filter.stage))
        result.filters[tab].stage = filter.stage;
      if (
        ["all", "寻常", "精选", "珍藏", "hidden"].indexOf(filter.rarity) !== -1
      )
        result.filters[tab].rarity = filter.rarity;
    });
    ["positions", "cabinetPositions"].forEach(function (key) {
      Object.keys(result[key]).forEach(function (id) {
        var position = value[key] && value[key][id];
        if (Number.isFinite(position) && position >= 0)
          result[key][id] = Math.min(1000000, position);
      });
    });
    return result;
  }
  function rememberScroll() {
    if (working || dialogOpen) return;
    ui.positions[ui.view] = window.pageYOffset;
    if (ui.view === "cabinet")
      ui.cabinetPositions[ui.cabinetTab] = window.pageYOffset;
  }
  function scheduleUI() {
    clearTimeout(uiTimer);
    uiTimer = setTimeout(async function savePreferences() {
      if (!state || frozen) return;
      if (busy || working) {
        uiTimer = setTimeout(savePreferences, 500);
        return;
      }
      if (JSON.stringify(state.journal.ui) === JSON.stringify(ui)) return;
      await commit(function () {
        return engine.rememberUI(state, ui);
      }, true);
    }, 700);
  }
  async function commit(transform, silent) {
    if (!state || busy || frozen) return false;
    var next;
    try {
      next = transform();
      next.journal.ui = copy(ui);
    } catch (error) {
      message(error.message, true);
      return false;
    }
    busy = true;
    if (!silent) render();
    var pendingTimer = setTimeout(function () {
      notice("保存尚未确认，请稍候。当前箱子会在读档后继续。");
    }, 5000);
    try {
      await platform.save(next);
      state = next;
      notice(
        platform.storageMode() === "memory"
          ? "当前环境的存档能力尚未确认，本次进度仅保留到页面关闭。"
          : "",
      );
      return true;
    } catch (error) {
      frozen = true;
      notice("保存结果未确认，已暂停修改。请重新打开页面读取档案后继续。");
      message(error.message || "保存尚未确认", true);
      return false;
    } finally {
      clearTimeout(pendingTimer);
      busy = false;
      render();
    }
  }
  function navigate(view, position) {
    rememberScroll();
    ui.view = view;
    render();
    window.scrollTo(0, position === undefined ? ui.positions[view] : position);
    if (view === "mine" && ui.minePanel === "ranking") loadRanking(0);
    else clearTimeout(rankRetryTimer);
    scheduleUI();
  }
  function cabinetTab(tab) {
    rememberScroll();
    ui.cabinetTab = tab;
    renderCabinet();
    window.scrollTo(0, ui.cabinetPositions[tab]);
    scheduleUI();
  }
  function minePanel(panel) {
    ui.minePanel = panel;
    navigate("mine", 0);
  }
  async function openTheme(id) {
    if (state.journal.receipt && !state.journal.receipt.acknowledged) {
      if (
        !(await commit(function () {
          return engine.acknowledgeReceipt(state);
        }))
      )
        return;
    }
    ui.cabinetTab = "themes";
    navigate("cabinet", 0);
    var card = el("theme-" + id);
    if (card)
      window.scrollTo(
        0,
        Math.max(0, card.offsetTop - el("main-header").offsetHeight - 12),
      );
    scheduleUI();
  }

  function finishDialog() {
    el("dialog-overlay").hidden = true;
    el("detail-dialog").style.transform = "";
    sheetStart = null;
    if (!dialogOpen) return;
    dialogOpen = false;
    document.body.style.overflow = previousOverflow;
    if (previousFocus && document.contains(previousFocus))
      previousFocus.focus();
    previousFocus = null;
  }
  function closeDialog() {
    if (typeof el("detail-dialog").close === "function")
      el("detail-dialog").close();
    else el("detail-dialog").removeAttribute("open");
    finishDialog();
  }
  function showDialog(content, title) {
    clear(el("dialog-body"));
    var heading = node("h2", title);
    heading.id = "sheet-title";
    el("dialog-body").appendChild(heading);
    el("dialog-body").appendChild(content);
    if (dialogOpen) return;
    previousFocus = document.activeElement;
    previousOverflow = document.body.style.overflow;
    dialogOpen = true;
    document.body.style.overflow = "hidden";
    if (typeof el("detail-dialog").showModal === "function")
      el("detail-dialog").showModal();
    else {
      el("detail-dialog").setAttribute("open", "");
      el("dialog-overlay").hidden = false;
    }
    el("close-dialog").focus();
  }
  function confirm(content, title, label, callback) {
    var confirmButton = button(
      label,
      "primary",
      async function () {
        confirmButton.disabled = true;
        if (await callback()) closeDialog();
        else confirmButton.disabled = busy || frozen;
      },
      "confirm-action",
    );
    content.appendChild(confirmButton);
    showDialog(content, title);
  }
  function showRegions() {
    var content = node("div");
    catalog.stages.forEach(function (stage) {
      var row = node("div", null, "region-row");
      row.appendChild(node("h3", stage.name));
      row.appendChild(
        node(
          "p",
          engine.isPlayable(stage.id)
            ? format(stage.cost) + " 金币 / 箱 · 本轮试玩区域"
            : "后续区域 · 解锁条件 " +
                stage.requiredOpens +
                " 次鉴定 / " +
                format(stage.requiredReputation) +
                " 声望",
          "quiet",
        ),
      );
      var actions = node("div", null, "actions");
      if (engine.isPlayable(stage.id))
        actions.appendChild(button("返回当前区域", "secondary", closeDialog));
      actions.appendChild(
        button("查看八件物品与概率", "text-button", function () {
          showProbabilities(stage.id);
        }),
      );
      row.appendChild(actions);
      content.appendChild(row);
    });
    showDialog(content, "区域选择");
  }
  function showProbabilities(stageId) {
    var stage = engine.stageById(stageId);
    var content = node("div");
    content.appendChild(
      node(
        "p",
        "每箱 " +
          format(stage.cost) +
          " 金币，独立抽取一件。收藏目标不改变概率。",
        "quiet",
      ),
    );
    var table = node("table", null, "probability-table");
    var header = node("tr");
    ["物品", "概率", "价值", "声望"].forEach(function (text) {
      header.appendChild(node("th", text));
    });
    table.appendChild(header);
    catalog.items
      .filter(function (item) {
        return item.stageId === stageId;
      })
      .forEach(function (item) {
        var row = node("tr");
        [
          item.name,
          (item.weight / 100).toFixed(2) + "%",
          short(item.value),
          short(item.reputation),
        ].forEach(function (text) {
          row.appendChild(node("td", text));
        });
        table.appendChild(row);
      });
    content.appendChild(table);
    showDialog(content, stage.name + " · 物品概率");
  }
  function chooseGoal() {
    var content = node("div");
    catalog.themes.forEach(function (theme) {
      var status = engine.themeStatus(state, theme.id);
      var card = node("div", null, "goal-option");
      card.appendChild(node("h3", theme.name));
      card.appendChild(
        node(
          "p",
          "历史发现 " +
            status.discovered.length +
            "/" +
            theme.itemIds.length +
            " · " +
            (status.missing.length
              ? "还缺 " +
                status.missing
                  .map(function (id) {
                    return engine.itemById(id).name;
                  })
                  .join("、")
              : "图鉴已集齐"),
          "quiet",
        ),
      );
      card.appendChild(
        button(
          state.journal.targetTheme === theme.id ? "正在追踪" : "追踪这个目标",
          "secondary",
          async function () {
            if (
              await commit(function () {
                return engine.selectTheme(state, theme.id);
              })
            )
              closeDialog();
          },
        ),
      );
      card.appendChild(
        button("查看主题与陈列", "text-button", function () {
          closeDialog();
          openTheme(theme.id);
        }),
      );
      content.appendChild(card);
    });
    showDialog(content, "选择你的收藏目标");
  }
  function showItem(id, boxDetails) {
    var item = engine.itemById(id);
    var entry = state.inventory[id];
    var content = node("div");
    content.appendChild(art(item, "dialog-art"));
    content.appendChild(
      node(
        "p",
        item.rarity + " · " + engine.stageById(item.stageId).name,
        "eyebrow",
      ),
    );
    content.appendChild(node("p", item.story));
    content.appendChild(
      node(
        "p",
        "出售价值 " +
          format(item.value) +
          " 金币 · 发现声望 " +
          format(item.reputation),
      ),
    );
    content.appendChild(
      node(
        "p",
        "历史发现 " +
          (entry ? entry.found : 0) +
          " 次 · 当前持有 " +
          (entry ? entry.stock : 0) +
          " 件 · 单次概率 " +
          (item.weight / 100).toFixed(2) +
          "%",
        "quiet",
      ),
    );
    if (item.interaction)
      content.appendChild(
        node("p", "可观察的细节：" + item.interaction.clue.label, "quiet"),
      );
    if (boxDetails) {
      var cost = engine.stageById(item.stageId).cost;
      content.appendChild(
        node(
          "p",
          "本箱花费 " +
            format(cost) +
            " 金币 · 本箱价差 " +
            (item.value >= cost ? "+" : "−") +
            format(Math.abs(item.value - cost)) +
            " 金币",
          "quiet",
        ),
      );
    }
    if (entry && entry.stock > 0) {
      var protectedCount = state.journal.protectedItems[id] || 0;
      content.appendChild(
        button(
          protectedCount ? "取消一件收藏保护" : "保护一件，出售时保留",
          "secondary",
          async function () {
            if (
              await commit(function () {
                return engine.protect(state, id, !protectedCount);
              })
            ) {
              closeDialog();
              message(
                protectedCount
                  ? "收藏保护已取消"
                  : "已保护一件，多余库存仍可出售",
              );
            }
          },
          "protect-item",
        ),
      );
      var sellButton = button(
        "出售一件 · +" + short(item.value) + " 金币",
        "primary",
        function () {
          showSale(id);
        },
        "sell-inventory",
      );
      sellButton.disabled =
        busy || frozen || !!state.pending || entry.stock <= protectedCount;
      content.appendChild(sellButton);
      if (state.pending)
        content.appendChild(node("p", "先处理当前箱子，再出售库存。", "quiet"));
      else if (entry.stock <= protectedCount)
        content.appendChild(
          node("p", "最后一件已保护，可先取消保护再出售。", "quiet"),
        );
    }
    showDialog(content, item.name);
  }
  function showSale(id) {
    var preview;
    try {
      preview = id
        ? engine.salePreview(state, [{ id: id, quantity: 1 }])
        : engine.duplicateSalePlan(state);
    } catch (error) {
      message(error.message, true);
      return;
    }
    if (!preview.items.length) {
      message("当前没有多余库存。至少保留一件，并遵循保护与展位设置。");
      return;
    }
    var content = node("div");
    preview.items.forEach(function (entry) {
      content.appendChild(
        node(
          "p",
          engine.itemById(entry.id).name +
            " × " +
            entry.quantity +
            " → 剩余 " +
            (state.inventory[entry.id].stock - entry.quantity) +
            " 件",
        ),
      );
    });
    content.appendChild(
      node("p", "本次获得 " + format(preview.total) + " 金币"),
    );
    if (preview.affected.length)
      content.appendChild(
        node(
          "p",
          "出售后以下陈列会出现空位：" +
            preview.affected
              .map(function (themeId) {
                return engine.themeById(themeId).name;
              })
              .join("、"),
          "warning",
        ),
      );
    else
      content.appendChild(
        node("p", "会保留保护数量与当前展位所需库存。", "quiet"),
      );
    confirm(
      content,
      id ? "确认出售" : "确认出售多余库存",
      preview.affected.length
        ? "确认移出展位并出售"
        : "确认出售 · +" + short(preview.total) + " 金币",
      async function () {
        var success = await commit(function () {
          return id
            ? engine.sellInventory(state, id, true)
            : engine.sellDuplicates(state, preview);
        });
        if (success) message("金币已到账，历史发现与主题完成记录已保留");
        return success;
      },
    );
  }

  function renderHome() {
    var theme = engine.themeById(state.journal.targetTheme);
    if (theme) {
      var progress = engine.themeStatus(state, theme.id);
      el("goal-name").textContent = theme.name;
      el("goal-progress").textContent =
        "历史发现 " +
        progress.discovered.length +
        "/" +
        theme.itemIds.length +
        " · " +
        (progress.missing.length ? "看看还缺什么" : "图鉴已集齐，去看看陈列");
    } else {
      el("goal-name").textContent = "选择一个收藏目标";
      el("goal-progress").textContent = "让每次普通发现也有去处";
    }
    var receipt = state.journal.receipt && !state.journal.receipt.acknowledged;
    var cost = catalog.stages[0].cost;
    el("buy-button").textContent = busy
      ? "正在保存…"
      : state.pending
        ? "继续处理收藏箱"
        : receipt
          ? "查看刚才的收藏进展"
          : state.coins < cost
            ? "金币不足 · 去领取补给"
            : "开启收藏箱 · " + format(cost) + " 金币";
    el("buy-button").disabled = busy || frozen;
    el("home-prompt").textContent = state.pending
      ? "你的箱子已经暂存好了。"
      : receipt
        ? "这次发现，已经有了去处。"
        : "旧物里，藏着新的发现。";
    el("home-subtitle").textContent = state.pending
      ? "拆封与清理都能接着完成，箱内物品已保存。"
      : "留一件陈列，把多余的变成下一次寻宝。";
    el("home-hint").textContent = state.pending
      ? "再次进入会继续同一个箱子"
      : "每箱一件 · 区域面板内可查看概率";
  }
  function rarityClass(item) {
    return item.rarity === "典藏隐藏"
      ? "legendary-item"
      : item.hidden
        ? "hidden-item"
        : "";
  }
  function renderCabinet() {
    document.querySelectorAll("[data-cabinet]").forEach(function (control) {
      var selected = control.getAttribute("data-cabinet") === ui.cabinetTab;
      control.classList.toggle("selected", selected);
      control.setAttribute("aria-pressed", String(selected));
    });
    var themes = ui.cabinetTab === "themes";
    el("cabinet-items").hidden = themes;
    el("theme-list").hidden = !themes;
    var held = Object.keys(state.inventory).filter(function (id) {
      return state.inventory[id].stock > 0;
    });
    el("cabinet-summary").textContent =
      "持有 " +
      held.length +
      " 种 · 历史发现 " +
      Object.keys(state.inventory).length +
      "/48";
    if (themes) {
      renderThemes();
      return;
    }
    var owned = ui.cabinetTab === "owned";
    var filters = ui.filters[ui.cabinetTab];
    el("filter-stage").value = filters.stage;
    el("filter-rarity").value = filters.rarity;
    var items = catalog.items.filter(function (item) {
      var entry = state.inventory[item.id];
      return (
        (!owned || (entry && entry.stock > 0)) &&
        (filters.stage === "all" || item.stageId === filters.stage) &&
        (filters.rarity === "all" ||
          (filters.rarity === "hidden"
            ? item.hidden
            : item.rarity === filters.rarity))
      );
    });
    el("collection-summary").textContent = owned
      ? "当前持有 " + items.length + " 种，保护或陈列后再处理多余库存。"
      : "历史发现 " +
        Object.keys(state.inventory).length +
        "/48 · 当前筛选 " +
        items.length +
        " 种";
    el("sell-duplicates").hidden = !owned;
    el("sell-duplicates").disabled = busy || frozen || !!state.pending;
    el("history-records").hidden = !owned;
    clear(el("collection-grid"));
    items.forEach(function (item) {
      var entry = state.inventory[item.id];
      var card = button(
        "",
        "collection-card " + rarityClass(item) + (!entry ? " unknown" : ""),
        function () {
          card.focus();
          showItem(item.id);
        },
      );
      card.disabled = false;
      card.setAttribute(
        "aria-label",
        item.name + "，" + (entry ? "持有 " + entry.stock + " 件" : "未发现"),
      );
      card.setAttribute("data-item-id", item.id);
      var frame = node("div", null, "art-frame");
      frame.appendChild(art(item));
      frame.appendChild(
        node("span", item.rarity, "card-badge " + rarityClass(item)),
      );
      if (entry && entry.stock > 0)
        frame.appendChild(node("span", "持有 " + entry.stock, "stock-count"));
      if (state.journal.protectedItems[item.id])
        frame.appendChild(node("span", "保护 1 件", "protected-mark"));
      card.appendChild(frame);
      var info = node("div", null, "collection-info");
      info.appendChild(node("strong", item.name));
      info.appendChild(
        node("span", short(item.value) + " 金币", "collection-value"),
      );
      info.appendChild(
        node(
          "span",
          entry ? "历史发现 " + entry.found + " 次" : "尚未发现",
          "quiet",
        ),
      );
      if (!owned)
        info.appendChild(
          node(
            "span",
            engine.stageById(item.stageId).name +
              " · " +
              (item.weight / 100).toFixed(2) +
              "%",
            "quiet",
          ),
        );
      card.appendChild(info);
      el("collection-grid").appendChild(card);
    });
    el("collection-empty").hidden = items.length > 0;
    el("empty-title").textContent = owned
      ? "当前筛选里还没有持有的藏品"
      : "没有符合筛选条件的图鉴";
    el("empty-description").textContent = owned
      ? "把发现留在藏柜，才能保护、陈列或出售。数量为零的记录可在全部图鉴查看。"
      : "试试其他区域或品级。";
    clear(el("recent-items"));
    state.history.forEach(function (id) {
      var item = engine.itemById(id);
      var row = button("", "history-item", function () {
        row.focus();
        showItem(id);
      });
      row.disabled = false;
      row.appendChild(art(item));
      row.appendChild(node("span", item.name));
      el("recent-items").appendChild(row);
    });
    if (!state.history.length)
      el("recent-items").appendChild(
        node("p", "第一份发现还在等你。", "quiet"),
      );
  }
  function renderThemes() {
    clear(el("theme-list"));
    catalog.themes.forEach(function (theme) {
      var progress = engine.themeStatus(state, theme.id);
      var card = node("section", null, "theme-card");
      card.id = "theme-" + theme.id;
      card.appendChild(
        node(
          "p",
          state.journal.targetTheme === theme.id
            ? "当前追踪目标"
            : "街角收藏主题",
          "eyebrow",
        ),
      );
      card.appendChild(node("h2", theme.name));
      card.appendChild(node("p", theme.description, "quiet"));
      card.appendChild(
        node(
          "p",
          "图鉴 " +
            progress.discovered.length +
            "/" +
            theme.itemIds.length +
            (state.journal.completedThemes[theme.id]
              ? " · 已经集齐，记录保留"
              : " · 按历史发现计算"),
          "theme-progress",
        ),
      );
      var slots = node("div", null, "theme-slots");
      theme.itemIds.forEach(function (id) {
        var slot = node(
          "div",
          null,
          "theme-slot" + (progress.placed.indexOf(id) !== -1 ? " placed" : ""),
        );
        slot.appendChild(art(engine.itemById(id)));
        slot.appendChild(node("strong", engine.itemById(id).name));
        slot.appendChild(
          node(
            "small",
            progress.placed.indexOf(id) !== -1
              ? "正在陈列"
              : progress.held.indexOf(id) !== -1
                ? "已持有，可陈列"
                : "缺少实物",
          ),
        );
        slots.appendChild(slot);
      });
      card.appendChild(slots);
      card.appendChild(
        node(
          "p",
          progress.active
            ? "实物展台 " +
                progress.placed.length +
                "/" +
                theme.itemIds.length +
                " · 出售后空位会更新"
            : "展台尚未布置 · 实物陈列按当前持有计算",
          "quiet",
        ),
      );
      card.appendChild(
        node("p", "集齐图鉴可在成就页收录" + theme.rewardLabel, "quiet"),
      );
      var actions = node("div", null, "actions");
      actions.appendChild(
        button(
          state.journal.targetTheme === theme.id ? "正在追踪" : "追踪这个目标",
          "secondary",
          async function () {
            if (
              await commit(function () {
                return engine.selectTheme(state, theme.id);
              })
            )
              message("首页正在追踪这个主题");
          },
        ),
      );
      var display = button(
        progress.active ? "收起这座陈列" : "布置已有藏品",
        "primary",
        async function () {
          if (
            await commit(function () {
              return engine.toggleExhibit(state, theme.id);
            })
          )
            message(
              progress.active
                ? "陈列已收起"
                : "实物已放上展台，缺位会随库存更新",
            );
        },
      );
      display.disabled =
        busy ||
        frozen ||
        !!state.pending ||
        (!progress.active && !progress.held.length);
      actions.appendChild(display);
      actions.appendChild(
        button("去街角寻宝", "text-button", async function () {
          if (state.journal.receipt && !state.journal.receipt.acknowledged)
            await commit(function () {
              return engine.acknowledgeReceipt(state);
            });
          navigate("home", 0);
        }),
      );
      card.appendChild(actions);
      el("theme-list").appendChild(card);
    });
  }
  function achievementProgress(entry) {
    if (entry.condition.type === "theme") {
      var theme = engine.themeById(entry.condition.themeId);
      return {
        current: engine.themeStatus(state, theme.id).discovered.length,
        target: theme.itemIds.length,
      };
    }
    return {
      current: Math.min(
        entry.condition.target,
        engine.achievementValue(state, entry),
      ),
      target: entry.condition.target,
    };
  }
  function renderAchievements() {
    clear(el("achievement-list"));
    clear(el("completed-achievements"));
    var completed = Object.keys(state.journal.completedAchievements).length;
    el("achievement-summary").textContent =
      "已达成 " +
      completed +
      " / " +
      catalog.achievements.length +
      " · 奖励为收藏装饰";
    var sorted = catalog.achievements.slice().sort(function (a, b) {
      var x = achievementProgress(a),
        y = achievementProgress(b);
      var aDeferred =
        a.condition.type === "regions" &&
        !state.journal.completedAchievements[a.id];
      var bDeferred =
        b.condition.type === "regions" &&
        !state.journal.completedAchievements[b.id];
      return (
        Number(aDeferred) - Number(bDeferred) ||
        y.current / y.target - x.current / x.target ||
        a.condition.target - b.condition.target
      );
    });
    sorted.forEach(function (entry) {
      var record = state.journal.completedAchievements[entry.id];
      var claimed = state.journal.claimedAchievements.indexOf(entry.id) !== -1;
      var progress = achievementProgress(entry);
      var card = node(
        "div",
        null,
        "achievement-card" + (record ? " completed" : ""),
      );
      card.setAttribute("data-achievement", entry.id);
      card.appendChild(node("p", entry.category, "eyebrow"));
      card.appendChild(node("h2", entry.name));
      card.appendChild(node("p", entry.description, "quiet"));
      if (record)
        card.appendChild(
          node(
            "p",
            record.source === "legacy"
              ? "根据已有档案补记"
              : "在第 " + record.atOpen + " 次鉴定时达成",
            "quiet",
          ),
        );
      else
        card.appendChild(
          node(
            "p",
            progress.current + " / " + progress.target,
            "achievement-progress",
          ),
        );
      card.appendChild(
        node(
          "p",
          entry.reward.kind === "background"
            ? "奖励：暖光展台背景"
            : "奖励：" +
                (entry.reward.kind === "title" ? "称号" : "档案印章") +
                "「" +
                entry.reward.value +
                "」",
          "reward-label",
        ),
      );
      if (record) {
        var claim = button(
          claimed ? "已收录" : "收录奖励",
          "secondary",
          async function () {
            if (
              await commit(function () {
                return engine.claimAchievement(state, entry.id);
              })
            )
              message("收藏装饰已收录，可在我的查看");
          },
        );
        claim.disabled = busy || frozen || claimed;
        claim.setAttribute("data-claim", entry.id);
        card.appendChild(claim);
      }
      if (entry.condition.themeId)
        card.appendChild(
          button("查看对应主题", "text-button", function () {
            openTheme(entry.condition.themeId);
          }),
        );
      (record
        ? el("completed-achievements")
        : el("achievement-list")
      ).appendChild(card);
    });
    if (!completed)
      el("completed-achievements").appendChild(
        node("p", "你的每一步发现，都将在这里留下记录。", "quiet"),
      );
  }
  function renderMine() {
    el("profile-mode").textContent =
      platform.storageMode() === "native" ? "小红书收藏家" : "本机收藏家";
    el("profile-title").textContent = state.journal.settings.title;
    el("profile-found").textContent =
      Object.keys(state.inventory).length + " / 48";
    el("reputation").textContent = short(state.reputation);
    el("rank-availability").textContent = platform.canRank()
      ? "查看公开声望总榜与本人名次"
      : "当前环境暂未开放排行榜";
    el("open-ranking").disabled = !platform.canRank();
    el("cloud-availability").textContent = TreasureCloud.isAvailable()
      ? "查看账号云档与备份状态"
      : "查看本机保存说明";
    el("mine-overview").hidden = ui.minePanel !== "overview";
    ["supply", "cloud", "ranking", "settings"].forEach(function (panel) {
      el(panel + "-panel").hidden = ui.minePanel !== panel;
    });
    el("setting-quick").checked = state.journal.settings.quick;
    el("setting-sound").checked = state.journal.settings.sound;
    el("setting-quick").disabled = el("setting-sound").disabled =
      busy || frozen;
    clear(el("stamp-list"));
    state.journal.claimedAchievements.forEach(function (id) {
      var entry = catalog.achievements.find(function (item) {
        return item.id === id;
      });
      el("stamp-list").appendChild(
        node(
          "span",
          entry.reward.kind === "background" ? "暖光展台" : entry.reward.value,
          "archive-stamp",
        ),
      );
    });
    el("cosmetic-description").textContent =
      "当前称号：" +
      state.journal.settings.title +
      " · 展台：" +
      (state.journal.settings.backdrop === "warm" ? "暖光展台" : "纸色工作室");
    renderCloud();
    updateCommission();
  }
  function renderCloud() {
    if (!state) return;
    var status = TreasureCloud.getStatus();
    el("cloud-title").textContent = TreasureCloud.isAvailable()
      ? "账号云档"
      : "本机收藏档案";
    el("cloud-status").textContent = status.message;
    el("local-save-description").textContent =
      platform.storageMode() === "browser"
        ? "进度保存在此浏览器。账号云档需要在已授权的小红书作品内使用。"
        : platform.storageMode() === "native"
          ? "每次购买和处理结果都会先写入本机，账号云档可用时另行备份。"
          : "本次试玩只保留在内存，页面关闭后无法恢复。";
    var disabled =
      busy ||
      frozen ||
      TreasureCloud.isWorking() ||
      !TreasureCloud.isAvailable();
    el("backup-cloud").disabled =
      disabled ||
      ["conflict", "unknown", "disabled"].indexOf(status.kind) !== -1;
    el("check-cloud").disabled = disabled;
    el("restore-cloud").disabled =
      disabled ||
      !status.hasRemote ||
      !!state.pending ||
      status.kind === "unknown";
  }
  function updateCommission() {
    if (!state) return;
    var seconds = Math.max(
      0,
      Math.ceil((state.commissionReadyAt - Date.now()) / 1000),
    );
    var amount = catalog.stages[0].cost * catalog.commissionRewardMultiplier;
    el("commission-button").textContent = seconds
      ? seconds + " 秒后可整理"
      : "整理仓库 · +" + short(amount) + " 金币";
    el("commission-button").disabled =
      busy || frozen || seconds > 0 || !!state.pending;
    el("commission-hint").textContent = state.pending
      ? "当前箱子已暂存，请先完成鉴定与去向选择。"
      : "每 60 秒可完成一次 · 当前试玩区域补给 " + format(amount) + " 金币";
  }
  function render() {
    if (!state) return;
    document.body.setAttribute(
      "data-backdrop",
      state.journal.settings.backdrop,
    );
    document.body.classList.toggle("in-workbench", working);
    el("workbench-view").hidden = !working;
    ["home", "cabinet", "achievements", "mine"].forEach(function (view) {
      el(view + "-view").hidden = working || view !== ui.view;
    });
    document.querySelectorAll("[data-view]").forEach(function (control) {
      var selected = control.getAttribute("data-view") === ui.view;
      control.classList.toggle("active", selected);
      if (selected) control.setAttribute("aria-current", "page");
      else control.removeAttribute("aria-current");
    });
    el("coins").textContent = short(state.coins);
    el("coins").title = format(state.coins);
    var held = Object.keys(state.inventory).filter(function (id) {
      return state.inventory[id].stock > 0;
    }).length;
    el("collection-count").textContent = held + " 种持有";
    var unclaimed = Object.keys(state.journal.completedAchievements).filter(
      function (id) {
        return state.journal.claimedAchievements.indexOf(id) === -1;
      },
    ).length;
    el("achievement-count").textContent = unclaimed
      ? unclaimed + " 待收录"
      : "";
    el("save-status").textContent = frozen
      ? "保存待确认 ↗"
      : busy
        ? "正在保存…"
        : platform.storageMode() === "memory"
          ? "临时试玩 · 进度不保存 ↗"
          : platform.storageMode() === "native"
            ? "本机已保存 ↗"
            : "浏览器已保存 ↗";
    renderHome();
    if (ui.view === "cabinet") renderCabinet();
    if (ui.view === "achievements") renderAchievements();
    renderMine();
    if (working) renderWork();
  }

  function resultMeaning(item, result) {
    var completed = (result && result.completedThemes) || [];
    var goal = engine.themeById(result && result.goalId);
    if (completed.length) {
      var theme = engine.themeById(
        completed.indexOf(result.goalId) !== -1 ? result.goalId : completed[0],
      );
      return { text: theme.name + "已集齐", themeId: theme.id };
    }
    if (
      result &&
      result.first &&
      goal &&
      goal.itemIds.indexOf(item.id) !== -1
    ) {
      var progress = engine.themeStatus(state, goal.id);
      return {
        text:
          goal.name +
          "新增一件 · " +
          progress.discovered.length +
          "/" +
          goal.itemIds.length,
        themeId: goal.id,
      };
    }
    if (result && result.first)
      return { text: "首次发现，已加入全部图鉴", themeId: null };
    var entry = state.inventory[item.id];
    return {
      text:
        "重复发现 · 当前持有 " +
        (entry ? entry.stock : 0) +
        " 件，可留一件陈列或出售多余",
      themeId: null,
    };
  }
  function cleaningSnapshot() {
    return {
      mask: runtime.mask.slice(),
      sleeve: runtime.sleeve,
      clueFound: runtime.clueFound,
    };
  }
  function ensureRuntime(pending) {
    var key =
      state.profileId +
      ":" +
      state.openCount +
      ":" +
      pending.itemId +
      ":" +
      pending.phase;
    if (runtime.key === key) return;
    runtime.key = key;
    runtime.pointer = null;
    runtime.seal = 0;
    runtime.dirty = false;
    var cleaning = pending.cleaning;
    runtime.mask = cleaning.mask.length
      ? cleaning.mask.slice()
      : new Array(4096).fill(255);
    runtime.sleeve = cleaning.sleeve;
    runtime.clueFound = cleaning.clueFound;
    runtime.touched = cleaning.sleeve > 0 || cleaning.mask.length > 0;
    paintDust();
  }
  function renderWork() {
    var pending = state.pending;
    var receipt = !pending && state.journal.receipt;
    if (!pending && !receipt) {
      working = false;
      render();
      return;
    }
    var item = engine.itemById(pending ? pending.itemId : receipt.itemId);
    var phase = pending ? pending.phase : "receipt";
    var revealed = phase === "revealed" || phase === "receipt";
    if (pending) ensureRuntime(pending);
    el("work-back").disabled = busy;
    el("stage-label").textContent = engine.stageById(item.stageId).name;
    el("workbench").classList.toggle("interactive", !!pending && !revealed);
    el("discovery").classList.toggle("is-hidden", revealed && item.hidden);
    el("discovery").classList.toggle(
      "is-legendary",
      revealed && item.rarity === "典藏隐藏",
    );
    el("discovery").classList.toggle(
      "is-new",
      phase === "revealed" && pending.result.first,
    );
    el("workbench-view").classList.toggle("is-receipt", phase === "receipt");
    el("chest-button").hidden = phase !== "sealed";
    el("seal-strip").hidden = phase !== "sealed";
    el("object-frame").hidden = phase === "sealed";
    el("discovered-art").style.backgroundPosition =
      (item.artColumn / 7) * 100 + "% " + (item.artRow / 5) * 100 + "%";
    el("discovered-art").setAttribute(
      "aria-label",
      revealed ? item.name : "正在清理的藏品",
    );
    el("dust-canvas").hidden = phase !== "dust" || pending.operation !== "dust";
    el("paper-sleeve").hidden =
      phase !== "dust" || pending.operation !== "sleeve";
    el("rarity").hidden = !revealed;
    el("rarity").textContent = item.rarity;
    el("result-content").hidden = phase !== "revealed";
    el("receipt-content").hidden = phase !== "receipt";
    el("cleaning-feedback").hidden = phase !== "dust";
    el("clue-feedback").hidden = phase !== "dust" || !runtime.clueFound;
    el("clue-feedback").textContent = engine.interaction(item).clue.text;
    el("clue-point").hidden = true;
    el("discovery-description").classList.remove("hint-dismissed");
    clear(el("actions"));
    if (phase === "sealed") {
      el("step-label").textContent = "拆开封条";
      el("discovery-title").textContent = "这箱旧物，等你打开。";
      el("discovery-description").textContent =
        "左右拉动封条，或使用下方按钮。";
      el("actions").appendChild(
        button(
          state.journal.settings.quick ? "快速鉴定" : "直接完成鉴定",
          "secondary",
          revealFast,
          "fast-reveal",
        ),
      );
      el("actions").appendChild(
        button(
          "点击拆封",
          "primary",
          async function () {
            await commit(function () {
              return engine.unseal(state);
            });
          },
          "unseal-button",
        ),
      );
      el("action-hint").textContent = "箱内结果已保存，暂存后也能继续。";
    } else if (phase === "dust") {
      var sleeve = pending.operation === "sleeve";
      el("step-label").textContent = sleeve ? "打开收藏纸套" : "清理藏品";
      el("discovery-title").textContent = sleeve
        ? "拉下纸套，认出它的轮廓。"
        : "拭去浮尘，找找它的细节。";
      el("discovery-description").textContent = sleeve
        ? "从纸套把手向下拉，藏品会逐渐露出。"
        : "在藏品表面来回擦拭，动作会直接作用于浮尘。";
      el("actions").appendChild(
        button(
          state.journal.settings.quick ? "快速鉴定" : "直接完成鉴定",
          "secondary",
          revealFast,
          "fast-reveal",
        ),
      );
      el("action-hint").textContent = "清理进度可暂存，开出的物品不会重抽。";
      updateCleaningFeedback(item);
    } else if (phase === "revealed") {
      el("step-label").textContent = item.hidden ? "珍藏档案" : "鉴定完成";
      el("discovery-title").textContent = item.name;
      el("discovery-description").textContent =
        item.rarity === "典藏隐藏" && pending.result.first
          ? "首次建立典藏档案 · " + item.story
          : item.story;
      el("reward-value").textContent = short(item.value);
      el("reward-reputation").textContent = "+" + short(item.reputation);
      var meaning = resultMeaning(item, pending.result);
      el("result-meaning").textContent =
        meaning.text + (meaning.themeId ? " ↗" : "");
      el("result-meaning").onclick = meaning.themeId
        ? function () {
            showGoalProgress(meaning.themeId);
          }
        : function () {
            showItem(item.id, true);
          };
      el("actions").appendChild(
        button(
          state.inventory[item.id].stock > 1
            ? "留在藏柜，保留备用"
            : "留一件，用于陈列",
          "primary",
          function () {
            settle(false);
          },
          "keep-button",
        ),
      );
      var protectedCount = state.journal.protectedItems[item.id] || 0;
      var sell = button(
        "出售这件 · +" + short(item.value) + " 金币",
        "secondary",
        function () {
          settle(true);
        },
        "sell-button",
      );
      sell.disabled =
        busy || frozen || state.inventory[item.id].stock <= protectedCount;
      el("actions").appendChild(sell);
      el("action-hint").textContent =
        sell.disabled && protectedCount
          ? "这件藏品已保护，出售会保留保护数量。"
          : "图鉴发现与声望会保留，选择这件实物的去向。";
    } else {
      el("step-label").textContent =
        receipt.action === "sold" ? "已出售，金币到账" : "已收入藏柜";
      el("discovery-title").textContent = item.name;
      el("discovery-description").textContent =
        receipt.action === "sold"
          ? "历史发现与声望已保留，可继续追踪收藏目标。"
          : "可以把它放进主题展位，或保护一件留作收藏。";
      clear(el("receipt-content"));
      var theme = engine.themeById(
        (receipt.result && receipt.result.goalId) || state.journal.targetTheme,
      );
      if (theme) {
        var progress = engine.themeStatus(state, theme.id);
        el("receipt-content").appendChild(node("h2", theme.name));
        el("receipt-content").appendChild(
          node(
            "p",
            "历史发现 " +
              progress.discovered.length +
              "/" +
              theme.itemIds.length +
              " · 当前持有 " +
              progress.held.length +
              "/" +
              theme.itemIds.length,
            "quiet",
          ),
        );
      }
      el("actions").appendChild(
        button("继续寻宝", "primary", continueHome, "continue-button"),
      );
      if (theme)
        el("actions").appendChild(
          button(
            "查看目标与陈列",
            "secondary",
            function () {
              working = false;
              openTheme(theme.id);
            },
            "view-goal",
          ),
        );
      el("action-hint").textContent = "下一次购买由你选择。";
    }
    el("work-back").textContent =
      phase === "receipt" ? "← 返回寻宝" : "← 暂存返回";
  }
  function showGoalProgress(id) {
    var theme = engine.themeById(id);
    var progress = engine.themeStatus(state, id);
    var content = node("div");
    theme.itemIds.forEach(function (itemId) {
      var item = engine.itemById(itemId);
      content.appendChild(
        node(
          "p",
          (progress.discovered.indexOf(itemId) !== -1
            ? "已发现 · "
            : "还缺 · ") + item.name,
        ),
      );
    });
    content.appendChild(
      node(
        "p",
        "图鉴 " +
          progress.discovered.length +
          "/" +
          theme.itemIds.length +
          " · 实物 " +
          progress.held.length +
          "/" +
          theme.itemIds.length,
        "quiet",
      ),
    );
    showDialog(content, theme.name);
  }
  async function enterWork() {
    unlockAudio();
    if (
      !state.pending &&
      !(state.journal.receipt && !state.journal.receipt.acknowledged)
    ) {
      if (state.coins < catalog.stages[0].cost) {
        minePanel("supply");
        return;
      }
      if (
        !(await commit(function () {
          return engine.purchase(state, "stage-1", engine.randomRoll());
        }))
      )
        return;
    }
    rememberScroll();
    working = true;
    render();
    window.scrollTo(0, 0);
  }
  async function persistCleaning() {
    if (!runtime.dirty || !state.pending || state.pending.phase !== "dust")
      return true;
    var snapshot = cleaningSnapshot();
    if (
      await commit(function () {
        return engine.saveCleaning(state, snapshot);
      }, true)
    ) {
      runtime.dirty = false;
      return true;
    }
    return false;
  }
  async function leaveWork() {
    if (busy) return;
    if (!(await persistCleaning())) return;
    runtime.pointer = null;
    runtime.seal = 0;
    el("seal-strip").style.transform = "";
    working = false;
    navigate("home", 0);
  }
  async function revealFast() {
    unlockAudio();
    var item = engine.itemById(state.pending.itemId);
    if (
      await commit(function () {
        return engine.fastReveal(state);
      })
    ) {
      revealEffect(item);
      syncRank();
    }
  }
  async function finishManual() {
    var item = engine.itemById(state.pending.itemId);
    var cleaning = cleaningSnapshot();
    if (
      await commit(function () {
        return engine.appraise(engine.saveCleaning(state, cleaning), true);
      })
    ) {
      runtime.dirty = false;
      revealEffect(item);
      syncRank();
    }
  }
  function revealEffect(item) {
    el("discovered-art").classList.remove("fade-in");
    void el("discovered-art").offsetWidth;
    el("discovered-art").classList.add("fade-in");
    window.scrollTo(0, 0);
    playRare(item);
  }
  async function settle(sell, confirmed) {
    if (sell && !confirmed) {
      var current = engine.itemById(state.pending.itemId);
      var preview = engine.salePreview(state, [
        { id: current.id, quantity: 1 },
      ]);
      if (preview.affected.length) {
        var content = node("div");
        content.appendChild(
          node(
            "p",
            "出售「" +
              current.name +
              "」1 件，获得 " +
              format(current.value) +
              " 金币，剩余 " +
              (state.inventory[current.id].stock - 1) +
              " 件。",
          ),
        );
        content.appendChild(
          node(
            "p",
            "这件物品已补入当前陈列，出售会留下空位。历史集齐记录和声望保留。",
            "quiet",
          ),
        );
        confirm(content, "出售会影响陈列", "确认出售并更新展位", function () {
          return settle(true, true);
        });
        return false;
      }
    }
    if (
      await commit(function () {
        return engine.settle(state, sell, !!confirmed);
      })
    ) {
      window.scrollTo(0, 0);
      message(
        sell ? "金币已到账，发现记录已保留" : "藏品已留下，可用于陈列或保护",
      );
      return true;
    }
    return false;
  }
  async function continueHome() {
    if (
      await commit(function () {
        return engine.acknowledgeReceipt(state);
      })
    ) {
      working = false;
      navigate("home", 0);
    }
  }

  function paintDust() {
    var context = maskCanvas.getContext("2d");
    var image = context.createImageData(64, 64);
    for (var index = 0; index < 4096; index += 1) {
      var noise = Math.imul(index ^ (index >>> 3), 1597334677);
      var grain = (((noise ^ (noise >>> 16)) >>> 0) % 9) - 4;
      image.data[index * 4] = 199 + grain;
      image.data[index * 4 + 1] = 188 + grain;
      image.data[index * 4 + 2] = 165 + grain;
      image.data[index * 4 + 3] =
        runtime.mask[index] === undefined ? 255 : runtime.mask[index];
    }
    context.putImageData(image, 0, 0);
    var canvas = el("dust-canvas");
    var brush = canvas.getContext("2d");
    brush.clearRect(0, 0, 260, 260);
    brush.imageSmoothingEnabled = true;
    brush.drawImage(maskCanvas, 0, 0, 260, 260);
  }
  function coverage() {
    return (
      runtime.mask.reduce(function (total, alpha) {
        return total + (255 - alpha) / 255;
      }, 0) / 4096
    );
  }
  function clueVisible(item) {
    var clue = engine.interaction(item).clue;
    if (state.pending.operation === "sleeve")
      return runtime.sleeve > clue.y + 0.08;
    var count = 0;
    var revealed = 0;
    for (
      var y = Math.max(0, Math.floor((clue.y - clue.radius) * 64));
      y < Math.min(64, (clue.y + clue.radius) * 64);
      y += 1
    ) {
      for (
        var x = Math.max(0, Math.floor((clue.x - clue.radius) * 64));
        x < Math.min(64, (clue.x + clue.radius) * 64);
        x += 1
      ) {
        count += 1;
        if (runtime.mask[y * 64 + x] < 100) revealed += 1;
      }
    }
    return count > 0 && revealed / count > 0.55;
  }
  function wipeLine(from, to) {
    var rect = el("object-frame").getBoundingClientRect();
    var x0 = ((from.x - rect.left) / rect.width) * 64;
    var y0 = ((from.y - rect.top) / rect.height) * 64;
    var x1 = ((to.x - rect.left) / rect.width) * 64;
    var y1 = ((to.y - rect.top) / rect.height) * 64;
    var steps = Math.max(
      1,
      Math.ceil(Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)) / 2),
    );
    for (var step = 0; step <= steps; step += 1) {
      var px = x0 + ((x1 - x0) * step) / steps;
      var py = y0 + ((y1 - y0) * step) / steps;
      var radius = 7;
      for (
        var y = Math.max(0, Math.floor(py - radius));
        y < Math.min(64, py + radius);
        y += 1
      ) {
        for (
          var x = Math.max(0, Math.floor(px - radius));
          x < Math.min(64, px + radius);
          x += 1
        ) {
          var distance =
            Math.sqrt((x - px) * (x - px) + (y - py) * (y - py)) / radius;
          if (distance < 1) {
            var opacity = Math.min(1, (1 - distance) * 2);
            runtime.mask[y * 64 + x] = Math.round(
              runtime.mask[y * 64 + x] * (1 - opacity),
            );
          }
        }
      }
    }
    runtime.dirty = true;
    paintDust();
  }
  function updateCleaningFeedback(item) {
    var sleeve = state.pending.operation === "sleeve";
    var amount = sleeve ? runtime.sleeve : coverage();
    if (sleeve)
      el("paper-sleeve").style.transform =
        "translateY(" + runtime.sleeve * 100 + "%)";
    el("clue-feedback").hidden = !runtime.clueFound;
    el("clue-feedback").textContent = engine.interaction(item).clue.text;
    el("discovery-description").classList.toggle(
      "hint-dismissed",
      runtime.touched && !runtime.clueFound,
    );
    var dots = el("cleaning-feedback").querySelectorAll("span");
    dots[0].classList.toggle("lit", amount > 0.03);
    dots[1].classList.toggle("lit", runtime.clueFound);
    dots[2].classList.toggle(
      "lit",
      amount > (sleeve ? 0.7 : 0.38) && runtime.clueFound,
    );
    el("cleaning-label").textContent = runtime.clueFound
      ? "已经认出细节，继续完成清理"
      : amount > 0.1
        ? "轮廓正慢慢露出来"
        : "试着从物品表面开始";
    var clue = engine.interaction(item).clue;
    el("clue-point").hidden = sleeve || runtime.clueFound || amount < 0.24;
    el("clue-point").style.left = clue.x * 100 + "%";
    el("clue-point").style.top = clue.y * 100 + "%";
  }
  el("workbench").addEventListener("pointerdown", function (event) {
    if (
      !state ||
      !state.pending ||
      state.pending.phase === "revealed" ||
      busy ||
      frozen
    )
      return;
    unlockAudio();
    runtime.pointer = {
      x: event.clientX,
      y: event.clientY,
      startY: event.clientY,
      startSleeve: runtime.sleeve,
    };
    runtime.seal = 0;
    el("workbench").setPointerCapture(event.pointerId);
    el("seal-strip").classList.add("dragging");
  });
  el("workbench").addEventListener("pointermove", function (event) {
    if (!runtime.pointer || !state.pending || busy || frozen) return;
    var pending = state.pending;
    var point = { x: event.clientX, y: event.clientY };
    if (pending.phase === "sealed") {
      runtime.seal += point.x - runtime.pointer.x;
      el("seal-strip").style.transform =
        "translateX(" + Math.max(-90, Math.min(90, runtime.seal)) + "px)";
      runtime.pointer.x = point.x;
      if (Math.abs(runtime.seal) >= 72) {
        runtime.pointer = null;
        commit(function () {
          return engine.unseal(state);
        });
      }
      return;
    }
    runtime.touched = true;
    if (pending.operation === "sleeve") {
      var rect = el("object-frame").getBoundingClientRect();
      runtime.sleeve = Math.max(
        0,
        Math.min(
          1,
          runtime.pointer.startSleeve +
            (point.y - runtime.pointer.startY) / rect.height,
        ),
      );
      runtime.dirty = true;
    } else wipeLine(runtime.pointer, point);
    runtime.pointer.x = point.x;
    runtime.pointer.y = point.y;
    var item = engine.itemById(pending.itemId);
    if (!runtime.clueFound && clueVisible(item)) runtime.clueFound = true;
    updateCleaningFeedback(item);
    if (
      runtime.clueFound &&
      (pending.operation === "sleeve"
        ? runtime.sleeve >= 0.78
        : coverage() >= 0.42)
    ) {
      runtime.pointer = null;
      finishManual();
    }
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (name) {
    el("workbench").addEventListener(name, function () {
      runtime.pointer = null;
      runtime.seal = 0;
      el("seal-strip").style.transform = "";
      el("seal-strip").classList.remove("dragging");
      if (!busy && state && state.pending && state.pending.phase === "dust")
        persistCleaning();
    });
  });
  function unlockAudio() {
    if (!state || !state.journal.settings.sound) return;
    try {
      var Constructor = window.AudioContext || window.webkitAudioContext;
      if (!Constructor) return;
      if (!audioContext) audioContext = new Constructor();
      if (audioContext.state === "suspended")
        audioContext.resume().catch(function () {});
    } catch (error) {}
  }
  function playRare(item) {
    if (
      !item.hidden ||
      !state.journal.settings.sound ||
      !audioContext ||
      audioContext.state !== "running" ||
      document.hidden
    )
      return;
    try {
      [523.25, 659.25, 783.99].forEach(function (frequency, index) {
        var oscillator = audioContext.createOscillator();
        var gain = audioContext.createGain();
        var start = audioContext.currentTime + index * 0.09;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.035, start + 0.025);
        gain.gain.exponentialRampToValueAtTime(
          0.001,
          start + (item.rarity === "典藏隐藏" ? 0.6 : 0.35),
        );
        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.7);
      });
    } catch (error) {}
  }

  async function syncRank() {
    try {
      await platform.submit(state.reputation);
    } catch (error) {
      message(
        platform.canRank()
          ? "声望已保存，榜单稍后可重试"
          : "当前作品暂未开放排行榜",
      );
    }
    renderMine();
  }
  async function loadRanking(attempt) {
    clearTimeout(rankRetryTimer);
    el("rank-list").textContent = "正在读取声望榜…";
    el("refresh-ranking").disabled = true;
    try {
      await platform.submit(state.reputation);
      var result = await platform.fetchRank();
      el("rank-sync-status").textContent = platform.isRankSynced(
        state.reputation,
      )
        ? "当前声望已同步。"
        : "新声望等待合并提交，约每 30 秒更新一次。";
      var statuses = {
        EXACT: "我的排名 · 第 " + result.mine.rank + " 名",
        OVER_LIMIT: "我的排名 · 500+",
        NO_SCORE: "本期尚无成绩",
        NOT_PARTICIPATING: "完成一次鉴定后参与排名",
      };
      el("my-rank").textContent =
        statuses[result.mine.status] || "本人排名待确认";
      clear(el("rank-list"));
      if (!result.list.length)
        el("rank-list").appendChild(node("p", "榜单目前为空。", "quiet"));
      result.list.forEach(function (entry) {
        var row = node("div", null, "rank-row");
        row.appendChild(node("span", entry.rank));
        row.appendChild(node("span", entry.nickname || "一位藏家"));
        row.appendChild(
          node("strong", Number(entry.score).toFixed(2) + " 指数"),
        );
        el("rank-list").appendChild(row);
      });
    } catch (error) {
      if (error.errCode === 2002 && attempt < 4) {
        el("rank-list").textContent = "榜单正在准备，稍后自动重试…";
        rankRetryTimer = setTimeout(
          function () {
            loadRanking(attempt + 1);
          },
          500 * Math.pow(2, attempt),
        );
      } else {
        el("rank-list").textContent = platform.canRank()
          ? "榜单暂不可读，请稍后重试。"
          : "当前作品暂未开放排行榜。";
      }
      renderMine();
    } finally {
      el("refresh-ranking").disabled = false;
    }
  }
  TreasureCloud.onChange(renderCloud);
  el("backup-cloud").onclick = async function () {
    await TreasureCloud.backup();
    renderCloud();
  };
  el("check-cloud").onclick = async function () {
    await TreasureCloud.check();
    renderCloud();
  };
  el("restore-cloud").onclick = function () {
    var content = node("div");
    content.appendChild(
      node(
        "p",
        "金币、藏品、目标、陈列和成就将恢复为账号云档。当前本机进度会先留存恢复备份。",
      ),
    );
    confirm(content, "读取账号云档？", "保留本机备份并读取", async function () {
      if (busy) return false;
      busy = true;
      try {
        state = await TreasureCloud.restore();
        ui = restoreUI(state.journal.ui);
        working = false;
        runtime.key = null;
        render();
        message("账号云档已恢复");
        return true;
      } catch (error) {
        if (error.localWriteUncertain) {
          frozen = true;
          notice("恢复写入尚未确认，请重新打开页面读取档案。");
        }
        message(error.message, true);
        return false;
      } finally {
        busy = false;
        render();
      }
    });
  };
  el("buy-button").onclick = enterWork;
  el("work-back").onclick = leaveWork;
  el("brand-home").onclick = function () {
    navigate("home");
  };
  el("profile-entry").onclick = function () {
    navigate("mine");
  };
  el("home-goal").onclick = chooseGoal;
  el("choose-region").onclick = showRegions;
  el("save-status").onclick = function () {
    minePanel("cloud");
  };
  el("result-details").onclick = function () {
    if (state.pending) showItem(state.pending.itemId, true);
  };
  document.querySelectorAll("[data-view]").forEach(function (control) {
    control.onclick = function () {
      navigate(control.getAttribute("data-view"));
    };
  });
  document.querySelectorAll("[data-cabinet]").forEach(function (control) {
    control.onclick = function () {
      cabinetTab(control.getAttribute("data-cabinet"));
    };
  });
  document.querySelectorAll("[data-mine-back]").forEach(function (control) {
    control.onclick = function () {
      minePanel("overview");
    };
  });
  el("open-ranking").onclick = function () {
    minePanel("ranking");
  };
  el("open-supply").onclick = function () {
    minePanel("supply");
  };
  el("open-cloud").onclick = function () {
    minePanel("cloud");
  };
  el("open-settings").onclick = function () {
    minePanel("settings");
  };
  el("refresh-ranking").onclick = function () {
    loadRanking(0);
  };
  catalog.stages.forEach(function (stage) {
    var option = node("option", stage.name);
    option.value = stage.id;
    el("filter-stage").appendChild(option);
  });
  el("filter-stage").onchange = function () {
    ui.filters[ui.cabinetTab].stage = this.value;
    renderCabinet();
    scheduleUI();
  };
  el("filter-rarity").onchange = function () {
    ui.filters[ui.cabinetTab].rarity = this.value;
    renderCabinet();
    scheduleUI();
  };
  el("clear-filters").onclick = function () {
    ui.filters[ui.cabinetTab] = { stage: "all", rarity: "all" };
    renderCabinet();
    scheduleUI();
  };
  el("empty-explore").onclick = function () {
    navigate("home", 0);
  };
  el("sell-duplicates").onclick = function () {
    showSale(null);
  };
  el("commission-button").onclick = async function () {
    if (
      await commit(function () {
        return engine.commission(state, Date.now());
      })
    )
      message("整理完成，补给金币已到账");
  };
  el("setting-quick").onchange = async function () {
    var enabled = this.checked;
    await commit(function () {
      return engine.updateSettings(state, { quick: enabled });
    });
  };
  el("setting-sound").onchange = async function () {
    var enabled = this.checked;
    if (
      await commit(function () {
        return engine.updateSettings(state, { sound: enabled });
      })
    )
      unlockAudio();
  };
  el("close-dialog").onclick = closeDialog;
  el("dialog-overlay").onclick = closeDialog;
  el("detail-dialog").addEventListener("close", function () {
    if (!this.hasAttribute("open")) finishDialog();
  });
  el("detail-dialog").addEventListener("cancel", function (event) {
    event.preventDefault();
    closeDialog();
  });
  el("detail-dialog").addEventListener("click", function (event) {
    if (event.target !== this) return;
    var rect = this.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      closeDialog();
  });
  document.addEventListener("keydown", function (event) {
    if (!dialogOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeDialog();
    }
    if (event.key === "Tab") {
      var controls = Array.from(
        el("detail-dialog").querySelectorAll(
          "button:not([disabled]),select,a[href]",
        ),
      ).filter(function (control) {
        return control.getClientRects().length > 0;
      });
      var first = controls[0],
        last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  el("sheet-handle").addEventListener("pointerdown", function (event) {
    if (!window.matchMedia("(max-width:700px)").matches) return;
    sheetStart = event.clientY;
    sheetDistance = 0;
    el("detail-dialog").classList.add("sheet-dragging");
    this.setPointerCapture(event.pointerId);
  });
  el("sheet-handle").addEventListener("pointermove", function (event) {
    if (sheetStart === null) return;
    sheetDistance = Math.max(0, Math.min(220, event.clientY - sheetStart));
    el("detail-dialog").style.transform = "translateY(" + sheetDistance + "px)";
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (name) {
    el("sheet-handle").addEventListener(name, function (event) {
      if (sheetStart === null) return;
      sheetStart = null;
      el("detail-dialog").classList.remove("sheet-dragging");
      if (event.type === "pointerup" && sheetDistance >= 90) closeDialog();
      else el("detail-dialog").style.transform = "";
    });
  });
  window.addEventListener(
    "scroll",
    function () {
      rememberScroll();
      if (!working && !dialogOpen) scheduleUI();
    },
    { passive: true },
  );
  document.addEventListener("visibilitychange", async function () {
    if (document.hidden) {
      if (audioContext && audioContext.state === "running")
        audioContext.suspend().catch(function () {});
      if (!busy && !frozen) {
        await persistCleaning();
        TreasureCloud.backup().catch(function () {});
      }
    }
  });
  setInterval(updateCommission, 1000);
  async function start() {
    try {
      state = await platform.load();
      ui = restoreUI(state.journal.ui);
      working =
        !!state.pending ||
        !!(state.journal.receipt && !state.journal.receipt.acknowledged);
      render();
      window.scrollTo(0, working ? 0 : ui.positions[ui.view]);
      if (platform.storageMode() === "memory")
        notice("当前环境的存档能力尚未确认，本次进度仅保留到页面关闭。");
      if (state.reputation > 0) syncRank();
    } catch (error) {
      notice(
        (error.message || "收藏档案读取失败，原档已保留。") +
          " 请重新打开后重试。",
      );
    }
  }
  start();
})();
