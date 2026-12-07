/* 仅使用文档公开的 miniTool API。浏览器试玩和小红书存档分别使用各自的存储。 */
var TreasurePlatform = (function () {
  "use strict";
  var key = "collector-vault-v1";
  var api = null;
  var version = null;
  var mode = "memory";
  var rankingEnabled = false;
  var rankingCache = null;
  var lastSubmitted = null;
  var currentState = null;
  var hasLocal = false;
  var lastSubmitAt = 0;
  var requestedReputation = 0;
  var rankTimer;
  var rankRequest = null;

  function parseVersion(options) {
    var raw =
      options && options.miniToolEnv && options.miniToolEnv.buildVersion;
    if (
      (typeof raw !== "number" && typeof raw !== "string") ||
      !/^[1-9]\d{6,}$/.test(String(raw))
    )
      return null;
    var value = Number(raw);
    return Number.isSafeInteger(value) ? Math.floor(value / 1000) : null;
  }

  async function detect() {
    mode = "memory";
    rankingEnabled = false;
    if (!window.xhs) {
      mode = "browser";
      return;
    }
    api = window.xhs.miniTool;
    version = parseVersion(window.xhs.launchOptions);
    if (version === null && api && typeof api.getLaunchOptions === "function") {
      try {
        version = parseVersion(await api.getLaunchOptions());
      } catch (error) {
        version = null;
      }
    }
    if (
      version !== null &&
      version >= 9460 &&
      api &&
      ["getStorage", "setStorage", "getStorageInfo"].every(function (name) {
        return typeof api[name] === "function";
      })
    ) {
      mode = "native";
    }
    rankingEnabled =
      mode === "native" &&
      version >= 9510 &&
      ["submitScore", "getRankList", "getMyRank"].every(function (name) {
        return typeof api[name] === "function";
      });
  }

  function decode(raw) {
    var state = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!TreasureEngine.validate(state))
      throw new Error("收藏档案格式异常，已保留原档。请重试读取。");
    return TreasureEngine.migrate(state);
  }

  function profileId() {
    var values = new Uint32Array(4);
    window.crypto.getRandomValues(values);
    return Array.from(values)
      .map(function (value) {
        return ("00000000" + value.toString(16)).slice(-8);
      })
      .join("");
  }

  function normalize(state) {
    if (!state.profileId) state.profileId = profileId();
    if (state.revision === undefined) state.revision = 0;
    return state;
  }

  async function readRaw(name) {
    var info = await api.getStorageInfo();
    if (!info || !Array.isArray(info.keys))
      throw new Error("无法确认收藏档案是否存在，请重新读取。");
    if (info.keys.indexOf(name) === -1) return undefined;
    var response = await api.getStorage({ key: name });
    if (!response) throw new Error("收藏档案读取结果为空，已保留原档。");
    return response.data !== undefined ? response.data : response;
  }

  async function writeRaw(name, data) {
    var response = await api.setStorage({
      key: name,
      data: JSON.stringify(data),
    });
    if (!response || response.errMsg !== "setStorage:ok")
      throw new Error("收藏档案写入尚未确认");
  }

  async function readLocal() {
    if (mode === "browser") {
      var raw = window.localStorage.getItem(key);
      hasLocal = raw !== null;
      return raw === null ? TreasureEngine.initialState() : decode(raw);
    }
    if (mode === "native") {
      var value = await readRaw(key);
      hasLocal = value !== undefined;
      return hasLocal ? decode(value) : TreasureEngine.initialState();
    }
    hasLocal = false;
    return TreasureEngine.initialState();
  }

  async function adopt(state) {
    if (!TreasureEngine.validate(state)) throw new Error("账号云档未通过校验");
    try {
      if (hasLocal) await writeRaw(key + ":before-cloud", currentState);
      await writeRaw(key, state);
      currentState = JSON.parse(JSON.stringify(state));
      hasLocal = true;
    } catch (error) {
      error.localWriteUncertain = true;
      throw error;
    }
  }

  async function load() {
    await detect();
    currentState = normalize(await readLocal());
    var available =
      mode === "native" &&
      version >= 9510 &&
      ["addCloudStorage", "updateCloudStorage", "queryCloudStorage"].every(
        function (name) {
          return typeof api[name] === "function";
        },
      );
    currentState = await TreasureCloud.initialize({
      available: available,
      api: api,
      state: currentState,
      hasLocal: hasLocal,
      storage: {
        adopt: adopt,
        readAttempt: async function () {
          var raw = await readRaw(key + ":cloud-attempt");
          if (raw === undefined) return null;
          return typeof raw === "string" ? JSON.parse(raw) : raw;
        },
        writeAttempt: function (value) {
          return writeRaw(key + ":cloud-attempt", value);
        },
      },
    });
    return currentState;
  }

  async function save(state) {
    if (!TreasureEngine.validate(state)) throw new Error("当前状态未通过校验");
    if (
      state.profileId !== currentState.profileId ||
      state.revision !== currentState.revision
    ) {
      throw new Error("当前进度已变化，请重新读取档案。");
    }
    state.revision += 1;
    var serialized = JSON.stringify(state);
    if (mode === "browser") window.localStorage.setItem(key, serialized);
    if (mode === "native") {
      await writeRaw(key, state);
    }
    currentState = JSON.parse(serialized);
    hasLocal = true;
    TreasureCloud.update(state);
  }

  function handleRankError(error) {
    if (error && [1005, 10003].indexOf(error.errCode) !== -1) {
      rankingEnabled = false;
      clearTimeout(rankTimer);
    }
    throw error;
  }

  async function submit(reputation) {
    if (!rankingEnabled || reputation === 0) return false;
    if (lastSubmitted === reputation) return true;
    requestedReputation = Math.max(requestedReputation, reputation);
    if (rankRequest) {
      await rankRequest;
      return lastSubmitted >= reputation;
    }
    var delay = 30000 - (Date.now() - lastSubmitAt);
    if (delay > 0) {
      if (!rankTimer)
        rankTimer = setTimeout(function () {
          rankTimer = null;
          submit(requestedReputation).catch(function () {});
        }, delay);
      return false;
    }
    clearTimeout(rankTimer);
    rankTimer = null;
    var scoreToSubmit = requestedReputation;
    lastSubmitAt = Date.now();
    rankRequest = Promise.resolve().then(function () {
      return api.submitScore({
        board: 1,
        score: TreasureEngine.rankScore(scoreToSubmit),
      });
    });
    try {
      var result = await rankRequest;
      if (!result || !Number.isFinite(result.score))
        throw new Error("声望提交结果尚未确认");
      lastSubmitted = scoreToSubmit;
      rankingCache = null;
      return lastSubmitted >= reputation;
    } catch (error) {
      handleRankError(error);
    } finally {
      rankRequest = null;
      if (rankingEnabled && requestedReputation > scoreToSubmit)
        submit(requestedReputation).catch(function () {});
    }
  }

  async function fetchRank() {
    if (rankingCache && Date.now() - rankingCache.time < 30000)
      return rankingCache;
    if (!rankingEnabled) throw new Error("当前环境暂未开放排行榜");
    try {
      var results = await Promise.all([
        api.getRankList({ board: 1, period: "all" }),
        api.getMyRank({ board: 1, period: "all" }),
      ]);
      if (!results[0] || !Array.isArray(results[0].data) || !results[1])
        throw new Error("榜单响应不完整");
      rankingCache = {
        time: Date.now(),
        list: results[0].data,
        mine: results[1],
      };
      return rankingCache;
    } catch (error) {
      handleRankError(error);
    }
  }

  return {
    load: load,
    save: save,
    submit: submit,
    fetchRank: fetchRank,
    canRank: function () {
      return rankingEnabled;
    },
    isRankSynced: function (reputation) {
      return reputation === 0 || lastSubmitted >= reputation;
    },
    storageMode: function () {
      return mode;
    },
  };
})();
