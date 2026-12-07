/* 账号级快照备份。每笔游戏交易先由 platform.js 写入本机档案。 */
var TreasureCloud = (function () {
  "use strict";
  var collection = "collector_vault_profiles_v1";
  var api;
  var storage;
  var latest;
  var remote = null;
  var attempt = null;
  var enabled = false;
  var working = false;
  var timer;
  var status = {
    kind: "disabled",
    message: "当前环境暂未开放账号云档。",
    hasRemote: false,
  };
  var listener = function () {};

  function copy(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function setStatus(kind, message) {
    status = { kind: kind, message: message, hasRemote: !!remote };
    listener(status);
  }

  function compatible(record) {
    return (
      record &&
      /^[a-f0-9]{24}$/.test(record.id) &&
      record.content &&
      record.content.formatVersion === 1 &&
      typeof record.content.operationId === "string" &&
      TreasureEngine.validate(record.content.state) &&
      typeof record.content.state.profileId === "string" &&
      Number.isSafeInteger(record.content.state.revision)
    );
  }

  async function query() {
    var response = await api.queryCloudStorage({
      collection: collection,
      limit: 2,
    });
    if (!response || !Array.isArray(response.items))
      throw new Error("账号云档响应不完整，请稍后核对。");
    if (response.items.length > 1 || response.nextCursor || response.hasMore) {
      throw new Error("发现多份账号云档，请保留本机进度并联系维护者核对。");
    }
    if (!response.items.length) return null;
    if (!compatible(response.items[0]))
      throw new Error("账号云档格式异常，现有档案已保留。");
    response.items[0].content.state = TreasureEngine.migrate(
      response.items[0].content.state,
    );
    return response.items[0];
  }

  function sameState(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
  }

  function compare(record) {
    remote = record;
    if (!record) {
      setStatus("ready", "本机进度尚未备份，可备份到当前小红书账号。");
      return;
    }
    var saved = record.content.state;
    if (
      saved.profileId !== latest.profileId ||
      saved.revision > latest.revision ||
      (saved.revision === latest.revision && !sameState(saved, latest))
    ) {
      setStatus(
        "conflict",
        "账号内已有另一份进度，读取云档后可继续。当前本机档案会先留存备份。",
      );
    } else if (sameState(saved, latest)) {
      setStatus("synced", "账号云档已更新，换设备后可恢复这份进度。");
    } else {
      setStatus("dirty", "新进度已保存在本机，等待备份到账号。");
    }
  }

  async function clearAttempt() {
    await storage.writeAttempt(null);
    attempt = null;
  }

  async function reconcile() {
    var record = await query();
    if (attempt) {
      if (!record || record.content.operationId !== attempt.operationId) {
        remote = record;
        setStatus(
          "unknown",
          "上次云端写入结果仍待确认，暂缓再次备份。请稍后核对云档。",
        );
        return false;
      }
      await clearAttempt();
    }
    compare(record);
    return true;
  }

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (
      !enabled ||
      attempt ||
      ["conflict", "error", "unknown"].indexOf(status.kind) !== -1
    )
      return;
    if (remote && sameState(remote.content.state, latest)) return;
    timer = setTimeout(function () {
      backup().catch(function () {});
    }, 60000);
  }

  async function initialize(options) {
    clearTimeout(timer);
    timer = null;
    enabled = false;
    working = false;
    remote = null;
    attempt = null;
    api = options.api;
    storage = options.storage;
    latest = copy(options.state);
    if (!options.available) {
      setStatus("disabled", "当前环境暂未开放账号云档。");
      return latest;
    }
    enabled = true;
    working = true;
    setStatus("loading", "正在核对当前账号的收藏档案…");
    try {
      attempt = await storage.readAttempt();
      if (
        attempt &&
        (!attempt.operationId || typeof attempt.operationId !== "string")
      ) {
        throw new Error("上次云端写入记录异常，请保留现有档案并联系维护者。");
      }
      var record = await query();
      if (attempt) {
        remote = record;
        if (!record || record.content.operationId !== attempt.operationId) {
          setStatus("unknown", "上次云端写入仍待确认，请稍后核对云档。");
          return latest;
        }
        await clearAttempt();
      }
      if (
        record &&
        (!options.hasLocal ||
          (record.content.state.profileId === latest.profileId &&
            record.content.state.revision > latest.revision))
      ) {
        var restored = copy(record.content.state);
        await storage.adopt(restored);
        latest = restored;
      }
      compare(record);
      return latest;
    } catch (error) {
      if (error.localWriteUncertain) throw error;
      if (error && [1006, 10003].indexOf(error.errCode) !== -1) {
        enabled = false;
        setStatus(
          "disabled",
          "当前作品暂未获得账号云档授权，本机进度照常保存。",
        );
      } else {
        setStatus(
          "error",
          error.message || "账号云档读取失败，本机进度已保留。请稍后核对。",
        );
      }
      return latest;
    } finally {
      working = false;
      listener(status);
    }
  }

  function update(state) {
    latest = copy(state);
    if (enabled && ["synced", "ready", "dirty"].indexOf(status.kind) !== -1) {
      setStatus("dirty", "新进度已保存在本机，等待备份到账号。");
      // 保持第一次未备份修改的时限，持续游玩也会定期落云。
      if (!timer) schedule();
    }
  }

  async function check() {
    if (!enabled || working) return false;
    working = true;
    try {
      var confirmed = await reconcile();
      if (confirmed) schedule();
      return confirmed;
    } catch (error) {
      setStatus("error", error.message || "账号云档暂时无法读取，请稍后重试。");
      return false;
    } finally {
      working = false;
      listener(status);
    }
  }

  async function backup() {
    if (!enabled || working) return false;
    working = true;
    clearTimeout(timer);
    timer = null;
    setStatus("saving", "正在备份账号云档…");
    try {
      if (attempt) {
        if (!(await reconcile())) return false;
      }
      var current = await query();
      if (
        current &&
        (!remote ||
          current.id !== remote.id ||
          current.content.operationId !== remote.content.operationId)
      ) {
        compare(current);
        if (status.kind !== "synced")
          setStatus(
            "conflict",
            "账号云档已在其他设备更新，请核对后读取云档。当前本机进度已保留。",
          );
        return false;
      }
      if (!current && remote)
        throw new Error("账号云档暂时无法找到，请先核对档案。");
      if (
        current &&
        (current.content.state.profileId !== latest.profileId ||
          current.content.state.revision > latest.revision)
      ) {
        compare(current);
        return false;
      }
      if (current && sameState(current.content.state, latest)) {
        compare(current);
        return true;
      }
      var snapshot = copy(latest);
      var token = new Uint32Array(4);
      window.crypto.getRandomValues(token);
      var operationId =
        snapshot.profileId +
        ":" +
        snapshot.revision +
        ":" +
        Array.from(token).join("-");
      var content = {
        formatVersion: 1,
        operationId: operationId,
        state: snapshot,
      };
      var pending = { operationId: operationId };
      // 先持久化在途标记。重启后发现它时只核对，避免未知结果被重新写入。
      await storage.writeAttempt(pending);
      attempt = pending;
      var response;
      try {
        response = current
          ? await api.updateCloudStorage({
              collection: collection,
              items: [{ id: current.id, content: content }],
            })
          : await api.addCloudStorage({
              collection: collection,
              items: [{ content: content }],
            });
      } catch (error) {
        if (
          error &&
          [
            1001, 1002, 1003, 1005, 1006, 10001, 10003, 2001, 2005, 2008, 2009,
          ].indexOf(error.errCode) !== -1
        ) {
          await clearAttempt();
          throw error;
        }
        // 网关错误和 2004 都可能已落库，继续用查询确认。
      }
      var outcome =
        response && Array.isArray(response.data) && response.data[0];
      if (outcome && outcome.status === "FAILED") {
        await clearAttempt();
        throw new Error("本次云档备份失败，本机进度已保留，可稍后重试。");
      }
      if (
        outcome &&
        outcome.status === "SUCCESS" &&
        (current || /^[a-f0-9]{24}$/.test(outcome.id))
      ) {
        await clearAttempt();
        compare({
          id: current ? current.id : outcome.id,
          collection: collection,
          content: content,
        });
        schedule();
        return true;
      }
      var confirmed = await reconcile();
      if (confirmed) schedule();
      return confirmed;
    } catch (error) {
      if (error && [1006, 10003].indexOf(error.errCode) !== -1) {
        enabled = false;
        setStatus("disabled", "账号云档暂未授权，本机进度已保留。");
      } else {
        setStatus(
          attempt ? "unknown" : "error",
          error.message || "云档备份尚未确认，本机进度已保留。",
        );
      }
      return false;
    } finally {
      working = false;
      listener(status);
    }
  }

  async function restore() {
    if (!enabled || working) throw new Error("请等待当前云档操作完成");
    if (attempt) throw new Error("上次写入仍待确认，请先核对云档");
    working = true;
    clearTimeout(timer);
    timer = null;
    try {
      var record = await query();
      if (!record) throw new Error("当前账号还没有云档，请先备份。");
      var restored = copy(record.content.state);
      await storage.adopt(restored);
      latest = restored;
      compare(record);
      return copy(restored);
    } finally {
      working = false;
      listener(status);
    }
  }

  return {
    initialize: initialize,
    update: update,
    backup: backup,
    restore: restore,
    check: check,
    getStatus: function () {
      return status;
    },
    isAvailable: function () {
      return enabled;
    },
    isWorking: function () {
      return working;
    },
    onChange: function (callback) {
      listener = callback;
    },
  };
})();
