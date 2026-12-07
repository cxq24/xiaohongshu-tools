(function () {
  "use strict";
  var catalog = TreasureCatalog;
  var engine = TreasureEngine;
  var platform = TreasurePlatform;
  var state = null;
  var selectedStage = catalog.stages[0].id;
  var busy = false;
  var frozen = false;
  var currentView = "explore";
  var gestureStart = null;
  var dustDistance = 0;
  var dustItemId = null;
  var toastTimer;
  var rankRetryTimer;
  var filters = { stage: "all", rarity: "all", stock: "all" };
  var interactionKey = null;
  var lastCoins = null;
  var lastReputation = null;
  var dialogShown = false;
  var previousFocus = null;
  var previousBodyOverflow = "";
  var sheetStart = null;
  var sheetDistance = 0;

  function el(id) {
    return document.getElementById(id);
  }
  function clear(element) {
    while (element.firstChild) element.removeChild(element.firstChild);
  }
  function closeDialog() {
    if (typeof el("detail-dialog").close === "function")
      el("detail-dialog").close();
    else el("detail-dialog").removeAttribute("open");
    finishDialogClose();
  }

  function finishDialogClose() {
    el("dialog-overlay").hidden = true;
    el("detail-dialog").style.transform = "";
    el("detail-dialog").classList.remove("sheet-returning");
    el("detail-dialog").classList.remove("sheet-dragging");
    sheetStart = null;
    sheetDistance = 0;
    if (!dialogShown) return;
    dialogShown = false;
    document.body.style.overflow = previousBodyOverflow;
    if (previousFocus && document.contains(previousFocus))
      previousFocus.focus();
    previousFocus = null;
  }
  function format(number) {
    return number.toLocaleString("zh-CN");
  }
  function short(number) {
    if (number >= 100000000)
      return (
        (number / 100000000).toFixed(2).replace(/0+$/, "").replace(/\.$/, "") +
        "亿"
      );
    if (number >= 10000)
      return (
        (number / 10000).toFixed(2).replace(/0+$/, "").replace(/\.$/, "") + "万"
      );
    return format(number);
  }

  function message(text, error) {
    el("toast").textContent = text;
    el("toast").classList.toggle("error-toast", !!error);
    el("toast").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el("toast").hidden = true;
    }, 3500);
  }

  function art(item, className) {
    var element = document.createElement("div");
    element.className = "item-art " + (className || "");
    element.style.backgroundPosition =
      (item.artColumn / 7) * 100 + "% " + (item.artRow / 5) * 100 + "%";
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", item.name);
    return element;
  }

  function showDialog(content) {
    clear(el("dialog-body"));
    el("dialog-body").appendChild(content);
    el("dialog-body").className = "dialog-body";
    var heading = content.querySelector("h2");
    if (heading) heading.id = "sheet-title";
    if (!dialogShown) {
      previousFocus = document.activeElement;
      previousBodyOverflow = document.body.style.overflow;
      dialogShown = true;
      document.body.style.overflow = "hidden";
      if (typeof el("detail-dialog").showModal === "function")
        el("detail-dialog").showModal();
      else {
        el("dialog-overlay").hidden = false;
        el("detail-dialog").setAttribute("open", "");
      }
      el("close-dialog").focus();
    }
  }

  function rarityClass(item) {
    if (item.rarity === "典藏隐藏") return "legendary-item";
    return item.hidden ? "hidden-item" : "";
  }

  function stat(label, value) {
    var block = document.createElement("div");
    var caption = document.createElement("span");
    caption.textContent = label;
    var number = document.createElement("strong");
    number.textContent = value;
    block.appendChild(caption);
    block.appendChild(number);
    return block;
  }

  function paragraph(text, className) {
    var node = document.createElement("p");
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function showProbabilities() {
    var stage = engine.stageById(selectedStage);
    var content = document.createElement("div");
    var heading = document.createElement("h2");
    heading.textContent = stage.name + " · 物品概率";
    content.appendChild(heading);
    content.appendChild(
      paragraph(
        "每箱花费 " +
          format(stage.cost) +
          " 金币，独立抽取一件。每位玩家的概率相同，已发现的物品仍会出现。",
      ),
    );
    var table = document.createElement("table");
    table.className = "probability-table";
    var header = document.createElement("tr");
    ["物品", "概率", "金币", "声望"].forEach(function (text) {
      var cell = document.createElement("th");
      cell.textContent = text;
      header.appendChild(cell);
    });
    table.appendChild(header);
    catalog.items
      .filter(function (item) {
        return item.stageId === stage.id;
      })
      .forEach(function (item) {
        var row = document.createElement("tr");
        [
          item.name + (item.hidden ? " ✧" : ""),
          (item.weight / 100).toFixed(2) + "%",
          short(item.value),
          short(item.reputation),
        ].forEach(function (text) {
          var cell = document.createElement("td");
          cell.textContent = text;
          row.appendChild(cell);
        });
        table.appendChild(row);
      });
    content.appendChild(table);
    content.appendChild(
      paragraph("✧ 为隐藏款。图鉴可提前查看全部物品。", "quiet"),
    );
    showDialog(content);
  }

  function showItem(id) {
    var item = engine.itemById(id);
    var entry = state.inventory[id];
    var content = document.createElement("div");
    content.appendChild(art(item, "dialog-art"));
    content.appendChild(
      paragraph(
        item.rarity + " / " + engine.stageById(item.stageId).name,
        "eyebrow",
      ),
    );
    var heading = document.createElement("h2");
    heading.textContent = item.name;
    content.appendChild(heading);
    content.appendChild(paragraph(item.story));
    var stats = document.createElement("div");
    stats.className = "detail-stats";
    stats.appendChild(stat("藏品估价 · 金币", format(item.value)));
    stats.appendChild(stat("每次发现 · 声望", "+" + format(item.reputation)));
    content.appendChild(stats);
    var metadata = document.createElement("div");
    metadata.className = "detail-meta";
    [
      "概率 " + (item.weight / 100).toFixed(2) + "%",
      "发现 " + (entry ? entry.found : 0) + " 次",
      "库存 " + (entry ? entry.stock : 0) + " 件",
    ].forEach(function (text) {
      var label = document.createElement("span");
      label.textContent = text;
      metadata.appendChild(label);
    });
    content.appendChild(metadata);
    if (!engine.unlocked(state, engine.stageById(item.stageId))) {
      content.appendChild(
        paragraph(
          "解锁「" +
            engine.stageById(item.stageId).name +
            "」后，可在该区域发现这件藏品。",
          "quiet",
        ),
      );
    }
    if (entry && entry.stock > 0) {
      var button = document.createElement("button");
      button.className = "primary";
      button.textContent = "出售一件 · +" + short(item.value) + " 金币";
      button.disabled = busy || frozen || !!state.pending;
      button.onclick = function () {
        change(function () {
          return engine.sellInventory(state, id);
        }).then(function (success) {
          if (success) {
            closeDialog();
            message("藏品已出售，发现记录与声望已保留");
          }
        });
      };
      content.appendChild(button);
    }
    showDialog(content);
  }

  function renderStages() {
    clear(el("stages"));
    catalog.stages.forEach(function (stage) {
      var available = engine.unlocked(state, stage);
      var button = document.createElement("button");
      button.className =
        "stage" +
        (stage.id === selectedStage ? " selected" : "") +
        (available ? "" : " locked");
      button.setAttribute("aria-pressed", String(stage.id === selectedStage));
      var title = document.createElement("strong");
      title.textContent = stage.name + (available ? "" : " · 未解锁");
      var subtitle = document.createElement("span");
      subtitle.textContent = available
        ? short(stage.cost) + " 金币 / 箱"
        : stage.requiredOpens +
          " 件 · " +
          short(stage.requiredReputation) +
          " 声望";
      button.appendChild(title);
      button.appendChild(subtitle);
      button.disabled = busy || frozen || !!state.pending;
      button.onclick = function () {
        if (!available) {
          message(
            "需累计鉴定 " +
              stage.requiredOpens +
              " 件，且达到 " +
              format(stage.requiredReputation) +
              " 声望",
          );
          return;
        }
        selectedStage = stage.id;
        render();
      };
      el("stages").appendChild(button);
    });
  }

  function renderWorkbench() {
    var pending = state.pending;
    var stage = engine.stageById(pending ? pending.stageId : selectedStage);
    var item = pending && engine.itemById(pending.itemId);
    var phase = pending && pending.phase;
    el("discovery").classList.toggle("is-revealed", phase === "revealed");
    el("discovery").classList.toggle(
      "is-hidden",
      !!(phase === "revealed" && item.hidden),
    );
    el("seal-strip").hidden = phase !== "sealed";
    el("interaction-feedback").hidden = phase !== "sealed" && phase !== "dust";
    var key = pending ? pending.itemId + ":" + phase : null;
    if (key !== interactionKey) {
      interactionKey = key;
      resetSeal();
      setInteractionProgress(0, phase);
    }
    el("reward-stats").hidden = phase !== "revealed";
    el("action-hint").className = "action-hint";
    el("stage-label").textContent = stage.name;
    el("open-count").textContent = "已鉴定 " + state.openCount + " 件";
    el("chest-button").hidden = phase === "revealed" || phase === "dust";
    el("chest-button").className = "chest-button " + (phase || "");
    el("chest-button").disabled = !pending || busy || frozen;
    el("discovered-art").hidden = phase !== "revealed" && phase !== "dust";
    el("dust-canvas").hidden = phase !== "dust";
    el("workbench").classList.toggle(
      "is-interactive",
      phase === "sealed" || phase === "dust",
    );
    if (phase === "dust" && dustItemId !== pending.itemId) {
      dustItemId = pending.itemId;
      paintDust();
    }
    if (phase !== "dust") dustItemId = null;
    el("rarity").hidden = phase !== "revealed";
    var labels = {
      sealed: [
        "轻轻拆封",
        "拉开封条，故事就开始了。",
        "在木箱上横向滑动，或点击下方按钮拆封。",
      ],
      dust: [
        "拭去浮尘",
        "宝贝就藏在这层时光下面。",
        "在藏品上来回擦拭，或点击下方按钮完成鉴定。",
      ],
      revealed: ["鉴定完成", item && item.name, item && item.story],
    };
    var copy = pending
      ? labels[phase]
      : ["封存的故事", "今天，会遇见什么？", stage.subtitle];
    el("step-label").textContent = copy[0];
    el("discovery-title").textContent = copy[1];
    el("discovery-description").textContent = copy[2];
    if (phase === "revealed" || phase === "dust") {
      el("discovered-art").style.backgroundPosition =
        (item.artColumn / 7) * 100 + "% " + (item.artRow / 5) * 100 + "%";
      el("discovered-art").setAttribute("aria-label", item.name);
      el("rarity").textContent = item.rarity;
      el("rarity").className = "rarity" + (item.hidden ? " hidden-rarity" : "");
    }
    clear(el("actions"));
    if (!pending) {
      actionButton(
        "buy-button",
        "挑选一箱 · " + short(stage.cost) + " 金币",
        true,
        function () {
          change(function () {
            return engine.purchase(state, stage.id, engine.randomRoll());
          });
        },
      );
      el("action-hint").textContent =
        "每箱一件 · 概率公开 · 资金不足可完成整理委托";
    } else if (phase === "sealed") {
      actionButton("unseal-button", "拆开封条", true, unseal);
      el("action-hint").textContent = "箱内物品已留档，稍后回来也能继续。";
    } else if (phase === "dust") {
      actionButton("appraise-button", "擦拭并鉴定", true, appraise);
      el("action-hint").textContent =
        "触摸动作影响揭晓过程，每个人的抽取概率相同。";
    } else {
      el("step-label").textContent = item.hidden
        ? "难得一见的发现"
        : "鉴定完成";
      el("reward-value").textContent = short(item.value);
      el("reward-reputation").textContent = "+" + short(item.reputation);
      actionButton(
        "sell-button",
        "出售 · +" + short(item.value) + " 金币",
        true,
        function () {
          settle(true);
        },
      );
      actionButton("keep-button", "收入藏柜", false, function () {
        settle(false);
      });
      var difference = item.value - stage.cost;
      el("action-hint").classList.add(difference >= 0 ? "profit" : "loss");
      el("action-hint").textContent =
        "本箱价差 " +
        (difference >= 0 ? "+" : "−") +
        format(Math.abs(difference)) +
        " 金币";
    }
  }

  function resetSeal() {
    el("seal-strip").classList.remove("dragging");
    el("seal-strip").style.transform = "";
    el("seal-strip").style.opacity = "";
  }

  function setInteractionProgress(progress, phase) {
    var percentage = Math.round(Math.min(1, Math.max(0, progress)) * 100);
    el("interaction-fill").style.width = percentage + "%";
    el("interaction-meter").setAttribute("aria-valuenow", String(percentage));
    el("interaction-label").textContent =
      (phase === "sealed" ? "拉开封条" : "擦拭藏品") +
      (percentage ? " · " + percentage + "%" : "");
  }

  function paintDust() {
    var context = el("dust-canvas").getContext("2d");
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "#c7bca5";
    context.fillRect(0, 0, 260, 260);
    for (var index = 0; index < 420; index += 1) {
      context.fillStyle = index % 2 ? "#d4c9b3" : "#b8ac96";
      context.beginPath();
      context.arc(
        (index * 67) % 260,
        (index * 107) % 260,
        0.5 + (index % 3) * 0.35,
        0,
        Math.PI * 2,
      );
      context.fill();
    }
  }

  function wipeDust(from, to) {
    var canvas = el("dust-canvas");
    var rect = canvas.getBoundingClientRect();
    var context = canvas.getContext("2d");
    context.globalCompositeOperation = "destination-out";
    context.lineWidth = 48;
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(
      ((from.x - rect.left) * 260) / rect.width,
      ((from.y - rect.top) * 260) / rect.height,
    );
    context.lineTo(
      ((to.x - rect.left) * 260) / rect.width,
      ((to.y - rect.top) * 260) / rect.height,
    );
    context.stroke();
    var pixels = context.getImageData(0, 0, 260, 260).data;
    var cleared = 0;
    var total = 0;
    for (var offset = 3; offset < pixels.length; offset += 32) {
      total += 1;
      if (pixels[offset] < 32) cleared += 1;
    }
    return cleared / total;
  }

  function actionButton(id, text, primary, callback) {
    var button = document.createElement("button");
    button.id = id;
    button.className = primary ? "primary" : "secondary";
    button.textContent = busy ? "正在保存…" : text;
    button.setAttribute("aria-busy", String(busy));
    button.disabled = busy || frozen;
    button.onclick = callback;
    el("actions").appendChild(button);
  }

  function renderCollection() {
    clear(el("collection-grid"));
    var visible = catalog.items.filter(function (item) {
      var entry = state.inventory[item.id];
      var stageMatches =
        filters.stage === "all" || item.stageId === filters.stage;
      var rarityMatches =
        filters.rarity === "all" ||
        (filters.rarity === "hidden"
          ? item.hidden
          : item.rarity === filters.rarity);
      var stockMatches =
        filters.stock === "all" ||
        (filters.stock === "found" ? !!entry : !!(entry && entry.stock > 0));
      return stageMatches && rarityMatches && stockMatches;
    });
    el("collection-summary").textContent =
      "已发现 " +
      Object.keys(state.inventory).length +
      " / 48 件 · 当前显示 " +
      visible.length +
      " 件";
    el("collection-grid").hidden = visible.length === 0;
    el("collection-empty").hidden = visible.length !== 0;
    el("empty-title").textContent =
      filters.stock === "stock"
        ? "这里还没有可出售的藏品"
        : "还没有符合条件的藏品";
    el("empty-description").textContent =
      filters.stock === "stock"
        ? "开箱后选择收入藏柜，就能在这里管理库存。"
        : "试试其他区域或品级，寻找下一件珍藏。";
    visible.forEach(function (item) {
      var entry = state.inventory[item.id];
      var card = document.createElement("button");
      card.className =
        "collection-card " + rarityClass(item) + (entry ? "" : " unknown");
      card.setAttribute(
        "aria-label",
        item.name +
          "，" +
          item.rarity +
          "，" +
          (entry ? "库存 " + entry.stock + " 件" : "尚未发现"),
      );
      var frame = document.createElement("div");
      frame.className = "art-frame";
      frame.appendChild(art(item));
      var badge = document.createElement("span");
      badge.className = "card-badge " + rarityClass(item);
      badge.textContent = item.rarity;
      frame.appendChild(badge);
      if (entry && entry.stock > 0) {
        var quantity = document.createElement("span");
        quantity.className = "stock-count";
        quantity.textContent = "库存 " + entry.stock;
        frame.appendChild(quantity);
      }
      card.appendChild(frame);
      var info = document.createElement("div");
      info.className = "collection-info";
      var name = document.createElement("strong");
      name.textContent = item.name;
      var value = document.createElement("span");
      value.className = "collection-value";
      value.textContent = short(item.value) + " 金币";
      var caption = document.createElement("span");
      caption.textContent = entry
        ? "已发现 " + entry.found + " 次"
        : "等待你的发现";
      info.appendChild(name);
      info.appendChild(value);
      info.appendChild(caption);
      card.appendChild(info);
      card.onclick = function () {
        card.focus();
        showItem(item.id);
      };
      el("collection-grid").appendChild(card);
    });
  }

  function renderProgress() {
    var next = catalog.stages.find(function (stage) {
      return !engine.unlocked(state, stage);
    });
    var available = catalog.stages.filter(function (stage) {
      return engine.unlocked(state, stage);
    });
    el("collector-title").textContent = [
      "初来乍到",
      "光影寻访者",
      "旋律收藏家",
      "艺术鉴赏家",
      "宝石鉴藏家",
      "星空收藏家",
    ][available.length - 1];
    if (next) {
      el("unlock-description").textContent =
        "下一站 " +
        next.name +
        "：已鉴定 " +
        state.openCount +
        "/" +
        next.requiredOpens +
        " 件，声望 " +
        short(state.reputation) +
        "/" +
        short(next.requiredReputation) +
        "。";
      el("progress-fill").style.width =
        Math.min(
          100,
          (state.openCount / next.requiredOpens) * 100,
          (state.reputation / next.requiredReputation) * 100,
        ) + "%";
      el("unlock-reward").textContent =
        "解锁时获得 " + short(next.unlockCoins) + " 金币补给";
    } else {
      el("unlock-description").textContent =
        "全部收藏区域已开放，接下来去寻找那些难得一见的隐藏珍藏。";
      el("progress-fill").style.width = "100%";
      el("unlock-reward").textContent = "48 件藏品，等待填满你的图鉴";
    }
    clear(el("recent-items"));
    if (!state.history.length)
      el("recent-items").appendChild(
        paragraph("你的第一件藏品，会是什么？", "quiet"),
      );
    state.history.slice(0, 8).forEach(function (id) {
      var button = document.createElement("button");
      button.className = "recent-item";
      button.setAttribute("aria-label", engine.itemById(id).name);
      button.appendChild(art(engine.itemById(id)));
      button.onclick = function () {
        button.focus();
        showItem(id);
      };
      el("recent-items").appendChild(button);
    });
    el("recent-total").textContent = state.openCount + " 次发现";
    updateCommission();
  }

  function updateCommission() {
    if (!state) return;
    var seconds = Math.max(
      0,
      Math.ceil((state.commissionReadyAt - Date.now()) / 1000),
    );
    var latest = catalog.stages
      .filter(function (stage) {
        return engine.unlocked(state, stage);
      })
      .pop();
    el("commission-button").textContent = seconds
      ? seconds + " 秒后可整理"
      : "整理委托 · +" +
        short(latest.cost * catalog.commissionRewardMultiplier) +
        " 金币";
    el("commission-button").disabled =
      seconds > 0 || busy || frozen || !!state.pending;
  }

  function render() {
    if (lastCoins !== null && state.coins !== lastCoins) {
      var coins = el("coins").parentElement;
      coins.classList.remove("resource-updated");
      void coins.offsetWidth;
      coins.classList.add("resource-updated");
    }
    if (lastReputation !== null && state.reputation !== lastReputation) {
      var reputation = el("reputation").parentElement;
      reputation.classList.remove("resource-updated");
      void reputation.offsetWidth;
      reputation.classList.add("resource-updated");
    }
    lastCoins = state.coins;
    lastReputation = state.reputation;
    el("coins").textContent = short(state.coins);
    el("coins").title = format(state.coins);
    el("reputation").textContent = short(state.reputation);
    el("reputation").title = format(state.reputation);
    el("collection-count").textContent =
      Object.keys(state.inventory).length + " / 48";
    renderStages();
    renderWorkbench();
    renderProgress();
    if (currentView === "collection") renderCollection();
    el("ranking-tab").hidden = !platform.canRank();
    renderCloud();
  }

  function renderCloud() {
    var cloud = TreasureCloud.getStatus();
    el("account-tab").hidden = !TreasureCloud.isAvailable();
    el("cloud-status").textContent = cloud.message;
    var titles = {
      synced: "已备份到账号",
      dirty: "有新的收藏进度",
      conflict: "请选择要继续的进度",
      unknown: "正在确认备份结果",
      error: "云档暂时不可用",
    };
    el("cloud-title").textContent = titles[cloud.kind] || "收藏档案";
    var locked =
      busy ||
      frozen ||
      TreasureCloud.isWorking() ||
      !TreasureCloud.isAvailable();
    el("backup-cloud").disabled =
      locked || ["conflict", "unknown", "disabled"].indexOf(cloud.kind) !== -1;
    el("check-cloud").disabled = locked;
    el("restore-cloud").disabled =
      locked ||
      !cloud.hasRemote ||
      cloud.kind === "unknown" ||
      !!(state && state.pending);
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
    if (busy || frozen || !state || state.pending) return;
    var content = document.createElement("div");
    var heading = document.createElement("h2");
    heading.textContent = "读取账号里的收藏进度？";
    content.appendChild(heading);
    content.appendChild(
      paragraph(
        "金币、藏品、声望和未完成的箱子将恢复为账号云档中的记录。当前本机进度会先保留一份恢复备份。",
      ),
    );
    var confirm = document.createElement("button");
    confirm.id = "confirm-restore";
    confirm.className = "primary";
    confirm.textContent = "保留本机备份并读取云档";
    confirm.onclick = async function () {
      confirm.disabled = true;
      busy = true;
      render();
      try {
        state = await TreasureCloud.restore();
        selectedStage = state.pending
          ? state.pending.stageId
          : catalog.stages
              .filter(function (stage) {
                return engine.unlocked(state, stage);
              })
              .pop().id;
        closeDialog();
        message("账号云档已恢复，可以继续收藏了");
      } catch (error) {
        if (error.localWriteUncertain) {
          frozen = true;
          el("storage-notice").className = "notice error";
          el("storage-notice").textContent =
            "云档恢复的本机写入未确认，已暂停操作。请重新打开页面读取档案。";
        }
        message(error.message || "云档暂未恢复，请稍后重试", true);
      } finally {
        busy = false;
        confirm.disabled = false;
        render();
      }
    };
    content.appendChild(confirm);
    showDialog(content);
  };

  async function change(transform) {
    if (!state || busy || frozen) return false;
    var next;
    try {
      next = transform();
    } catch (error) {
      message(error.message, true);
      return false;
    }
    busy = true;
    render();
    try {
      await platform.save(next);
      state = next;
    } catch (error) {
      frozen = true;
      el("storage-notice").textContent =
        "保存结果未确认，已暂停操作。重新打开页面读取档案后继续。";
      el("storage-notice").className = "notice error";
      message(error.message || "保存失败", true);
      return false;
    } finally {
      busy = false;
      render();
    }
    return true;
  }

  function unseal() {
    return change(function () {
      return engine.unseal(state);
    });
  }

  async function appraise() {
    var previousUnlocks = state.claimedUnlocks.length;
    var success = await change(function () {
      return engine.appraise(state);
    });
    if (!success) return;
    el("discovered-art").classList.remove("fade-in");
    void el("discovered-art").offsetWidth;
    el("discovered-art").classList.add("fade-in");
    if (window.matchMedia("(max-width: 700px)").matches) {
      var boundary =
        document.querySelector(".main-nav").getBoundingClientRect().top - 14;
      var overflow = el("actions").getBoundingClientRect().bottom - boundary;
      if (overflow > 0) window.scrollBy(0, overflow);
    }
    if (state.claimedUnlocks.length > Math.max(1, previousUnlocks))
      message("新的收藏区域已开放，解锁补给已到账");
    syncRank();
  }

  function settle(sell) {
    change(function () {
      return engine.settle(state, sell);
    }).then(function (success) {
      if (success)
        message(
          sell
            ? "金币已到账，发现记录与声望已保留"
            : "已收入藏柜，随时可以查看或出售",
        );
    });
  }

  async function syncRank() {
    try {
      await platform.submit(state.reputation);
      el("rank-sync-status").textContent = platform.isRankSynced(
        state.reputation,
      )
        ? "最新声望已同步。"
        : "最新声望等待同步，榜单约每 30 秒更新一次。";
    } catch (error) {
      if (!platform.canRank()) message("当前作品暂未开放排行榜");
      else message("声望已保存，榜单同步稍后可重试");
    }
    el("ranking-tab").hidden = !platform.canRank();
  }

  async function loadRanking(attempt) {
    clearTimeout(rankRetryTimer);
    el("rank-list").textContent = "正在读取藏家声望榜…";
    el("refresh-ranking").disabled = true;
    try {
      await platform.submit(state.reputation);
      var result = await platform.fetchRank();
      el("rank-sync-status").textContent =
        state.reputation === 0
          ? "完成鉴定后即可提交声望。"
          : platform.isRankSynced(state.reputation)
            ? "最新声望已同步。"
            : "最新声望等待同步，榜单约每 30 秒更新一次。";
      var mine = result.mine;
      var descriptions = {
        EXACT: "我的排名 · 第 " + mine.rank + " 名",
        OVER_LIMIT: "我的排名 · 500+",
        NO_SCORE: "本期还没有成绩",
        NOT_PARTICIPATING: "完成一次鉴定，即可参与排名",
      };
      el("my-rank").textContent =
        descriptions[mine.status] || "本人排名暂未确认";
      clear(el("rank-list"));
      if (!result.list.length)
        el("rank-list").appendChild(
          paragraph("还没有藏家上榜，来留下第一份发现吧。"),
        );
      result.list.forEach(function (entry) {
        var row = document.createElement("div");
        row.className = "rank-row";
        var rank = document.createElement("span");
        rank.textContent = entry.rank;
        var name = document.createElement("span");
        name.textContent = entry.nickname || "一位藏家";
        var score = document.createElement("strong");
        score.textContent = Number(entry.score).toFixed(2) + " 指数";
        row.appendChild(rank);
        row.appendChild(name);
        row.appendChild(score);
        el("rank-list").appendChild(row);
      });
    } catch (error) {
      if (error && error.errCode === 2002 && attempt < 4) {
        el("rank-list").textContent = "榜单正在准备，稍后自动重试…";
        rankRetryTimer = setTimeout(
          function () {
            loadRanking(attempt + 1);
          },
          500 * Math.pow(2, attempt),
        );
      } else {
        el("rank-list").textContent = platform.canRank()
          ? "榜单暂时读取失败，请稍后重试。"
          : "当前作品暂未开放排行榜。";
        el("my-rank").textContent = "";
      }
      el("ranking-tab").hidden = !platform.canRank();
    } finally {
      el("refresh-ranking").disabled = false;
    }
  }

  function navigate(view) {
    if (!state) return;
    currentView = view;
    document.querySelectorAll("[data-view]").forEach(function (button) {
      var active = button.getAttribute("data-view") === view;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    ["explore", "collection", "ranking", "account"].forEach(function (name) {
      el(name + "-view").hidden = view !== name;
    });
    if (view === "collection") renderCollection();
    if (view === "ranking") loadRanking(0);
    else clearTimeout(rankRetryTimer);
    window.scrollTo(0, 0);
  }

  catalog.stages.forEach(function (stage) {
    var option = document.createElement("option");
    option.value = stage.id;
    option.textContent = stage.name;
    el("filter-stage").appendChild(option);
  });
  el("filter-stage").onchange = function () {
    filters.stage = this.value;
    renderCollection();
  };
  el("filter-rarity").onchange = function () {
    filters.rarity = this.value;
    renderCollection();
  };
  document.querySelectorAll("[data-stock-filter]").forEach(function (button) {
    button.onclick = function () {
      filters.stock = button.getAttribute("data-stock-filter");
      document
        .querySelectorAll("[data-stock-filter]")
        .forEach(function (entry) {
          var selected = entry === button;
          entry.classList.toggle("selected", selected);
          entry.setAttribute("aria-pressed", String(selected));
        });
      renderCollection();
    };
  });
  el("clear-filters").onclick = function () {
    filters.stage = "all";
    filters.rarity = "all";
    el("filter-stage").value = "all";
    el("filter-rarity").value = "all";
    document.querySelector('[data-stock-filter="all"]').click();
  };
  document
    .querySelector(".wallet")
    .addEventListener("animationend", function (event) {
      event.target.classList.remove("resource-updated");
    });

  el("probability-button").onclick = showProbabilities;
  el("close-dialog").onclick = function () {
    closeDialog();
  };
  el("dialog-overlay").onclick = closeDialog;
  el("detail-dialog").addEventListener("close", function () {
    if (!el("detail-dialog").hasAttribute("open")) finishDialogClose();
  });
  el("detail-dialog").addEventListener("cancel", function (event) {
    event.preventDefault();
    closeDialog();
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && el("detail-dialog").hasAttribute("open"))
      closeDialog();
    if (event.key === "Tab" && dialogShown) {
      var controls = Array.from(
        el("detail-dialog").querySelectorAll(
          'button:not([disabled]), select, a[href], [tabindex="0"]',
        ),
      ).filter(function (element) {
        return element.getClientRects().length > 0;
      });
      var first = controls[0];
      var last = controls[controls.length - 1];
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
    if (!window.matchMedia("(max-width: 700px)").matches) return;
    sheetStart = event.clientY;
    sheetDistance = 0;
    el("detail-dialog").classList.remove("sheet-returning");
    el("detail-dialog").classList.add("sheet-dragging");
    el("sheet-handle").setPointerCapture(event.pointerId);
  });
  el("sheet-handle").addEventListener("pointermove", function (event) {
    if (sheetStart === null) return;
    sheetDistance = Math.min(220, Math.max(0, event.clientY - sheetStart));
    el("detail-dialog").style.transform = "translateY(" + sheetDistance + "px)";
  });
  function endSheetGesture(event) {
    if (sheetStart === null) return;
    sheetStart = null;
    el("detail-dialog").classList.remove("sheet-dragging");
    if (event.type === "pointerup" && sheetDistance >= 90) closeDialog();
    else {
      el("detail-dialog").classList.add("sheet-returning");
      el("detail-dialog").style.transform = "";
    }
  }
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (name) {
    el("sheet-handle").addEventListener(name, endSheetGesture);
  });
  el("detail-dialog").addEventListener("click", function (event) {
    if (event.target === el("detail-dialog")) {
      var rect = el("detail-dialog").getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        closeDialog();
    }
  });
  el("commission-button").onclick = function () {
    change(function () {
      return engine.commission(state, Date.now());
    }).then(function (success) {
      if (success) message("整理完成，金币补给已到账");
    });
  };
  el("refresh-ranking").onclick = function () {
    loadRanking(0);
  };
  document.querySelectorAll("[data-view]").forEach(function (button) {
    button.onclick = function () {
      navigate(button.getAttribute("data-view"));
    };
  });
  el("workbench").addEventListener("pointerdown", function (event) {
    if (
      !state ||
      !state.pending ||
      state.pending.phase === "revealed" ||
      busy ||
      frozen
    )
      return;
    gestureStart = { x: event.clientX, y: event.clientY };
    dustDistance = 0;
    el("seal-strip").classList.add("dragging");
    el("workbench").setPointerCapture(event.pointerId);
  });
  el("workbench").addEventListener("pointermove", function (event) {
    if (!gestureStart || !state.pending || busy || frozen) return;
    var dx = event.clientX - gestureStart.x;
    var point = { x: event.clientX, y: event.clientY };
    var phase = state.pending.phase;
    var progress;
    if (phase === "sealed") {
      dustDistance += dx;
      var offset = Math.max(-85, Math.min(85, dustDistance));
      el("seal-strip").style.transform = "translateX(" + offset + "px)";
      el("seal-strip").style.opacity = String(1 - Math.abs(offset) / 250);
      progress = Math.abs(dustDistance) / 72;
    } else progress = wipeDust(gestureStart, point) / 0.4;
    setInteractionProgress(progress, phase);
    var ready = progress >= 1;
    gestureStart = point;
    if (ready) {
      gestureStart = null;
      if (state.pending.phase === "sealed") unseal();
      else if (state.pending.phase === "dust") appraise();
    }
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(
    function (eventName) {
      el("workbench").addEventListener(eventName, function () {
        gestureStart = null;
        resetSeal();
        if (state && state.pending && state.pending.phase === "sealed")
          setInteractionProgress(0, "sealed");
      });
    },
  );
  el("chest-button").onclick = function () {
    if (state && state.pending && state.pending.phase === "sealed")
      message("横向拉开封条，或点下方「拆开封条」");
    else if (state && state.pending && state.pending.phase === "dust")
      message("来回擦拭木箱，或点下方「擦拭并鉴定」");
  };

  async function start() {
    try {
      state = await platform.load();
      selectedStage = state.pending
        ? state.pending.stageId
        : catalog.stages
            .filter(function (stage) {
              return engine.unlocked(state, stage);
            })
            .pop().id;
      var notices = {
        browser:
          "浏览器试玩 · 进度保存在此浏览器，排行榜需在已授权的小红书内体验。",
        native: "进度即时保存在本机 · 账号云档和声望榜以实际开放情况为准。",
        memory: "当前环境的存档能力尚未确认 · 本次试玩进度仅保留到页面关闭。",
      };
      el("storage-notice").textContent = notices[platform.storageMode()];
      render();
      if (state.reputation > 0) syncRank();
    } catch (error) {
      el("storage-notice").className = "notice error";
      el("storage-notice").textContent =
        (error.message || "收藏档案读取失败，已保留原档。") + " ";
      var retry = document.createElement("button");
      retry.className = "text-button";
      retry.textContent = "重新读取";
      retry.onclick = start;
      el("storage-notice").appendChild(retry);
    }
  }
  setInterval(updateCommission, 1000);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden && state && !busy && !frozen) {
      TreasureCloud.backup().catch(function () {});
    }
  });
  start();
})();
