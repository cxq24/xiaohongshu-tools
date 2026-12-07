const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { createSession, sleep } = require("./browser-session.cjs");
const root = path.resolve(__dirname, "..");
const ctx = vm.createContext({});
for (const f of ["catalog.js", "engine.js"])
  vm.runInContext(fs.readFileSync(path.join(root, "build", f), "utf8"), ctx);
const e = ctx.TreasureEngine;
let fixtureId = 0;
const fresh = (rolls = []) => {
  const id = "fixture-" + ++fixtureId;
  return `if(!sessionStorage.getItem('${id}')){localStorage.clear();sessionStorage.setItem('${id}','1');sessionStorage.setItem('rolls',${JSON.stringify(JSON.stringify(rolls))});}window.testRolls=JSON.parse(sessionStorage.getItem('rolls'));const realRandom=crypto.getRandomValues.bind(crypto);crypto.getRandomValues=function(array){if(array.length===1&&window.testRolls.length){array[0]=window.testRolls.shift();sessionStorage.setItem('rolls',JSON.stringify(window.testRolls));return array;}return realRandom(array);};`;
};
const fixtureState = (state) =>
  `localStorage.clear();localStorage.setItem('collector-vault-v1',${JSON.stringify(JSON.stringify(state))});`;
function draw(state, roll) {
  return e.settle(e.fastReveal(e.purchase(state, "stage-1", roll)), false);
}
const nativeMock = `localStorage.clear();window.nativeCalls=[];const records={};window.xhs={launchOptions:{miniToolEnv:{buildVersion:9510001}},miniTool:{getStorageInfo:async()=>({keys:Object.keys(records)}),getStorage:async({key})=>({data:records[key]}),setStorage:async({key,data})=>{records[key]=data;window.nativeState=JSON.parse(data);return {errMsg:'setStorage:ok'};},submitScore:async options=>{nativeCalls.push(options);return {score:options.score};},getRankList:async()=>({data:[{rank:1,score:1234,nickname:'测试藏家'}]}),getMyRank:async()=>({status:'EXACT',rank:1,score:1234})}};`;
const cloudMock =
  nativeMock +
  `window.nativeRecords=records;window.cloudRecords=[];window.cloudWriteCalls=0;window.xhs.miniTool.queryCloudStorage=async()=>({items:JSON.parse(JSON.stringify(window.cloudRecords))});window.xhs.miniTool.addCloudStorage=async({items})=>{window.cloudWriteCalls++;const id='000000000000000000000001';window.cloudRecords.push({id,collection:'collector_vault_profiles_v1',content:JSON.parse(JSON.stringify(items[0].content))});return {data:[{id,status:'SUCCESS'}]};};window.xhs.miniTool.updateCloudStorage=async({items})=>{window.cloudWriteCalls++;window.cloudRecords[0].content=JSON.parse(JSON.stringify(items[0].content));return {data:[{id:items[0].id,status:'SUCCESS'}]};};`;
(async () => {
  const s = await createSession();
  const cases = [];
  const check = (value, name) => {
    assert.ok(value, name);
    cases.push({ name, passed: true });
    console.log("PASS", name);
  };
  const ev = s.evaluate;
  const saved = s.saved;
  const pending = () => s.waitFor('!!document.getElementById("keep-button")');
  const swait = (expression) =>
    s.waitFor(
      `(()=>{const s=JSON.parse(localStorage.getItem('collector-vault-v1'));return s&&(${expression});})()`,
    );
  const nav = (tab) => s.click('[data-view="' + tab + '"]');
  const cab = (tab) => s.click('[data-cabinet="' + tab + '"]');
  try {
    await s.fixture(fresh([0, 3000, 5500, 0, 3000, 5500, 0, 3000, 5500, 7500]));
    check(
      await ev(
        'Array.from(document.querySelectorAll("#main-nav button")).map(x=>x.dataset.view).join(",")==="home,cabinet,achievements,mine"',
      ),
      "稳定的四个主栏目",
    );
    check(
      await ev(
        'document.getElementById("goal-name").textContent==="旧日生活三件套"&&document.getElementById("coins").textContent.includes("1.5")',
      ),
      "首页金币、区域与单一目标清楚",
    );
    await s.screenshot("home");
    await s.click("#choose-region");
    check(
      await ev('document.querySelectorAll(".region-row").length===6'),
      "区域面板列出六区及后续说明",
    );
    await s.click(".region-row .text-button");
    check(
      await ev('document.querySelectorAll(".probability-table tr").length===9'),
      "区域概率列全八种物品",
    );
    await s.click("#close-dialog");
    await nav("cabinet");
    check(
      await ev('document.querySelectorAll(".item-card").length===0'),
      "我的藏品不显示零库存",
    );
    await cab("guide");
    check(
      await ev('document.querySelectorAll("[data-item-id]").length===48'),
      "全部图鉴展示48种",
    );
    await ev(
      'document.getElementById("filter-stage").value="stage-2";document.getElementById("filter-stage").dispatchEvent(new Event("change"));',
    );
    check(
      await ev('document.querySelectorAll("[data-item-id]").length===8'),
      "图鉴区域筛选",
    );
    await cab("owned");
    check(
      await ev('document.getElementById("filter-stage").value==="all"'),
      "持有与图鉴筛选独立",
    );
    await cab("guide");
    check(
      await ev('document.getElementById("filter-stage").value==="stage-2"'),
      "子栏目记住筛选",
    );
    await ev(
      'document.getElementById("filter-stage").value="all";document.getElementById("filter-stage").dispatchEvent(new Event("change"));window.scrollTo(0,500)',
    );
    await sleep(100);
    const scroll = await ev("scrollY");
    await nav("home");
    await nav("cabinet");
    await sleep(150);
    check(
      Math.abs((await ev("scrollY")) - scroll) < 30,
      "栏目返回恢复浏览位置",
    );
    await nav("home");
    for (let box = 0; box < 10; box++) {
      await s.click("#buy-button");
      await s.waitFor('!!document.getElementById("unseal-button")');
      if (box === 0) {
        check(
          await ev(
            'getComputedStyle(document.getElementById("main-nav")).display==="none"&&getComputedStyle(document.getElementById("main-header")).display==="none"',
          ),
          "工作台收起全局导航与信息",
        );
        const paid = await saved();
        check(
          paid.coins === 14000 && paid.pending.itemId === "item-1-1",
          "购买时保存抽取及扣款",
        );
        await s.screenshot("work-sealed");
        await s.click("#work-back");
        await s.navigate();
        if (!(await ev('document.body.classList.contains("in-workbench")')))
          await s.click("#buy-button");
        check(
          (await saved()).pending.itemId === paid.pending.itemId &&
            (await saved()).coins === paid.coins,
          "暂存与刷新恢复同一箱且不重扣",
        );
        await s.click("#unseal-button");
        await s.waitFor('!document.getElementById("dust-canvas").hidden');
        let r = await ev(
          '(()=>{const r=document.getElementById("object-frame").getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()',
        );
        await s.drag(
          [
            { x: r.x + r.w * 0.12, y: r.y + r.h * 0.25 },
            { x: r.x + r.w * 0.3, y: r.y + r.h * 0.25 },
          ],
          true,
        );
        await swait("s.pending.cleaning.mask.length===4096");
        const mask = (await saved()).pending.cleaning.mask;
        check(
          mask.some((a) => a > 0 && a < 255) && mask.some((a) => a === 0),
          "真实触摸产生柔边连续擦痕",
        );
        await s.screenshot("wiping");
        await s.click("#work-back");
        await s.navigate();
        if (!(await ev('document.body.classList.contains("in-workbench")')))
          await s.click("#buy-button");
        check(
          JSON.stringify((await saved()).pending.cleaning.mask) ===
            JSON.stringify(mask),
          "清理遮罩取消和刷新后保留",
        );
        r = await ev(
          '(()=>{const r=document.getElementById("object-frame").getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()',
        );
        const pts = [];
        for (let y = 0.12, row = 0; y < 0.95; y += 0.14, row++) {
          for (const x of row % 2 ? [0.88, 0.12] : [0.12, 0.88])
            pts.push({ x: r.x + r.w * x, y: r.y + r.h * y });
        }
        await s.drag(pts);
        await pending();
        check(
          (await saved()).journal.events.cleaned,
          "擦拭发现真实细节后完成互动成就",
        );
        check(
          await ev(
            'document.getElementById("result-meaning").textContent.includes("新增一件")',
          ),
          "结果先展示普通物品的目标用途",
        );
        await s.screenshot("result");
        const rep = (await saved()).reputation;
        await s.navigate();
        if (!(await ev('document.body.classList.contains("in-workbench")')))
          await s.click("#buy-button");
        await pending();
        check((await saved()).reputation === rep, "鉴定结果刷新不重复结算声望");
      } else if (box === 2) {
        await s.click("#unseal-button");
        await s.waitFor('!document.getElementById("paper-sleeve").hidden');
        let r = await ev(
          '(()=>{const r=document.getElementById("object-frame").getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()',
        );
        await s.drag([
          { x: r.x + r.w / 2, y: r.y + r.h * 0.2 },
          { x: r.x + r.w / 2, y: r.y + r.h * 0.5 },
        ]);
        await swait("s.pending.cleaning.sleeve>0.2");
        const ratio = (await saved()).pending.cleaning.sleeve;
        await s.click("#work-back");
        await s.navigate();
        if (!(await ev('document.body.classList.contains("in-workbench")')))
          await s.click("#buy-button");
        check(
          (await saved()).pending.cleaning.sleeve === ratio,
          "纸套触摸进度可恢复",
        );
        await s.screenshot("sleeve");
        r = await ev(
          '(()=>{const r=document.getElementById("object-frame").getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()',
        );
        await s.drag([
          { x: r.x + r.w / 2, y: r.y + r.h * 0.25 },
          { x: r.x + r.w / 2, y: r.y + r.h * 0.83 },
        ]);
        await pending();
        check(
          (await saved()).journal.events.sleeve,
          "真实纸套手势与擦拭分别记录",
        );
        check(
          await ev(
            'document.getElementById("result-meaning").textContent.includes("已集齐")',
          ),
          "第三件普通物品反馈主题完成",
        );
      } else {
        await s.click("#fast-reveal");
        await pending();
      }
      await s.click("#keep-button");
      await s.waitFor('!!document.getElementById("continue-button")');
      check(
        (await saved()).openCount === box + 1 && !(await saved()).pending,
        "第" + (box + 1) + "箱去向只结算一次",
      );
      if (box === 0) {
        await s.navigate();
        if (!(await ev('document.body.classList.contains("in-workbench")')))
          await s.click("#buy-button");
        check(
          await ev(
            '!!document.getElementById("continue-button")&&!document.getElementById("keep-button")',
          ),
          "处理后刷新恢复进展回执",
        );
      }
      const coins = (await saved()).coins;
      await s.click("#continue-button");
      check(
        (await saved()).coins === coins && !(await saved()).pending,
        "继续寻宝不会自动购买第" + (box + 2) + "箱",
      );
    }
    check((await saved()).openCount === 10, "连续十次完整开箱");
    await nav("cabinet");
    await cab("themes");
    await s.click("#theme-daily-trio .primary");
    await swait('s.journal.exhibitions.includes("daily-trio")');
    check(
      await ev(
        'document.querySelectorAll("#theme-daily-trio .placed").length===3',
      ),
      "实物主题展台完整布置",
    );
    await s.screenshot("themes");
    await cab("owned");
    await s.screenshot("collection");
    await s.click('[data-item-id="item-1-1"]');
    await s.click("#protect-item");
    await swait('s.journal.protectedItems["item-1-1"]===1');
    await s.waitFor('!document.getElementById("detail-dialog").open');
    await s.click("#sell-duplicates");
    check(
      await ev(
        'document.getElementById("dialog-body").textContent.includes("剩余")&&document.getElementById("dialog-body").textContent.includes("金币")',
      ),
      "批量出售确认展示剩余与收益",
    );
    const before = (await saved()).coins;
    await s.click("#confirm-action");
    await swait("s.coins>" + before);
    check(
      (await saved()).inventory["item-1-1"].stock === 1 &&
        (await saved()).journal.protectedItems["item-1-1"] === 1,
      "批量出售保留保护件和陈列件",
    );
    await s.click('[data-item-id="item-1-1"]');
    check(
      await ev('document.getElementById("sell-inventory").disabled'),
      "保护末件不可单独出售",
    );
    await s.click("#protect-item");
    await swait('!s.journal.protectedItems["item-1-1"]');
    await s.click('[data-item-id="item-1-1"]');
    await s.click("#sell-inventory");
    check(
      await ev(
        'document.getElementById("dialog-body").textContent.includes("陈列")',
      ),
      "出售展品前有展位影响提示",
    );
    await s.click("#confirm-action");
    await swait('s.inventory["item-1-1"].stock===0');
    check(
      await ev('!document.querySelector("[data-item-id=item-1-1]")'),
      "出售末件从我的藏品移除",
    );
    await cab("guide");
    await s.click('[data-item-id="item-1-1"]');
    check(
      await ev(
        'document.getElementById("dialog-body").textContent.includes("发现")',
      ),
      "售罄物品保留历史发现",
    );
    await s.click("#close-dialog");
    await cab("themes");
    check(
      await ev(
        'document.querySelectorAll("#theme-daily-trio .placed").length===2&&document.querySelector("#theme-daily-trio").textContent.includes("已经集齐")',
      ),
      "展台出现空位，历史主题保持集齐",
    );
    await nav("achievements");
    const economy = {
      coins: (await saved()).coins,
      rep: (await saved()).reputation,
    };
    await s.click('[data-claim="daily-theme"]');
    await swait('s.journal.claimedAchievements.includes("daily-theme")');
    check(
      (await saved()).coins === economy.coins &&
        (await saved()).reputation === economy.rep,
      "称号奖励不改变金币与声望",
    );
    check(
      await ev('document.querySelector("[data-claim=daily-theme]").disabled'),
      "成就奖励收录一次",
    );
    await ev("window.scrollTo(0,0)");
    check(
      await ev(
        'document.querySelector("#achievement-list .achievement-card").getAttribute("data-achievement")!=="past-regions"',
      ),
      "优先展示本轮可以推进的成就",
    );
    await s.screenshot("achievements");
    await nav("mine");
    check(
      await ev('document.getElementById("open-ranking").disabled'),
      "浏览器显示真实不可用榜单状态",
    );
    await s.click("#open-supply");
    const funds = (await saved()).coins;
    await s.click("#commission-button");
    await swait("s.coins===" + (funds + 2000));
    check(
      await ev('document.getElementById("commission-button").disabled'),
      "补给遵守60秒冷却",
    );
    await s.click("[data-mine-back]");
    await s.click("#open-settings");
    await s.click("#setting-quick");
    await swait("s.journal.settings.quick");
    await s.navigate();
    check(
      await ev(
        'document.getElementById("setting-quick").checked&&!document.getElementById("settings-panel").hidden',
      ),
      "栏目和快速设置刷新保留",
    );
    await nav("home");
    await s.viewport(320, 780);
    check(
      await ev("document.documentElement.scrollWidth<=innerWidth"),
      "320像素首页无横向溢出",
    );
    await nav("cabinet");
    await cab("guide");
    check(
      await ev("document.documentElement.scrollWidth<=innerWidth"),
      "320像素图鉴无横向溢出",
    );
    await s.viewport(1360, 1000);
    await nav("home");
    await s.screenshot("desktop");
    await s.viewport(390, 844);
    // 旧档迁移，在页面读取时补算成就。
    let old = e.initialState();
    for (const roll of [0, 3000, 5500]) old = draw(old, roll);
    delete old.journal;
    await s.fixture(fixtureState(old));
    await nav("achievements");
    check(
      await ev('!!document.querySelector("[data-claim=daily-theme]")'),
      "旧档依据历史发现补算主题与成就",
    );
    await s.click('[data-claim="daily-theme"]');
    await swait('s.journal.claimedAchievements.includes("daily-theme")');
    check(
      (await saved()).coins === old.coins &&
        (await saved()).reputation === old.reputation,
      "旧档补算不改变财务",
    );
    // 稀有呈现、辅助路径和面板交互。
    await s.fixture(fresh([9999]));
    await s.click("#buy-button");
    let wr = await ev(
      '(()=>{const r=document.getElementById("workbench").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()',
    );
    await s.drag(
      [
        { x: wr.x, y: wr.y },
        { x: wr.x + 30, y: wr.y },
      ],
      true,
    );
    check(
      (await saved()).pending.phase === "sealed" &&
        (await ev(
          'document.getElementById("seal-strip").style.transform===""',
        )),
      "封条短拖取消复位",
    );
    await s.drag([
      { x: wr.x, y: wr.y },
      { x: wr.x + 85, y: wr.y },
    ]);
    await swait('s.pending.phase==="dust"');
    check((await saved()).journal.events.unsealed, "封条足量手势完成拆封");
    await s.click("#fast-reveal");
    await pending();
    check(
      await ev(
        'document.getElementById("discovery").classList.contains("is-legendary")&&document.getElementById("discovery-description").textContent.includes("首次建立典藏档案")',
      ),
      "典藏隐藏首次档案和独立品级表现",
    );
    await s.screenshot("hidden-result");
    await s.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    check(
      await ev(
        'getComputedStyle(document.getElementById("discovered-art")).animationName==="none"',
      ),
      "减少动态效果适用于典藏揭晓",
    );
    await s.click("#result-details");
    check(
      await ev(
        'document.getElementById("dialog-body").textContent.includes("本箱价差")',
      ),
      "价差移入结果详细资料",
    );
    await s.screenshot("item-detail");
    const handle = await ev(
      '(()=>{const r=document.getElementById("sheet-handle").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()',
    );
    await s.drag([handle, { x: handle.x, y: handle.y + 35 }], true);
    check(
      await ev(
        'document.getElementById("detail-dialog").open&&document.getElementById("detail-dialog").style.transform===""',
      ),
      "详情拖动取消回弹",
    );
    await s.click("#close-dialog");
    check(
      await ev('document.activeElement.id==="result-details"'),
      "详情关闭返回触发入口焦点",
    );
    await s.fixture(
      fresh() +
        `localStorage.setItem('collector-vault-v1',JSON.stringify({...${JSON.stringify(e.initialState())},coins:0}));`,
    );
    await s.click("#buy-button");
    check(
      await ev('!document.getElementById("supply-panel").hidden'),
      "金币不足直接进入补给",
    );
    let partial = draw(e.initialState(), 0);
    partial = e.toggleExhibit(partial, "daily-trio");
    partial = e.fastReveal(e.purchase(partial, "stage-1", 5500));
    await s.fixture(fixtureState(partial));
    await s.click("#sell-button");
    check(
      await ev(
        'document.getElementById("dialog-body").textContent.includes("陈列")',
      ),
      "结果页出售自动补位藏品也需明确确认",
    );
    await s.click("#confirm-action");
    await swait('!s.pending&&s.inventory["item-1-3"].stock===0');
    check(
      (await saved()).journal.receipt.action === "sold",
      "确认展位影响后可完成结果出售",
    );
    // 显式 mock 宿主，覆盖新版入口路由。
    await s.fixture(nativeMock);
    await nav("mine");
    check(
      await ev('!document.getElementById("open-ranking").disabled'),
      "支持宿主开启排行榜入口",
    );
    await s.click("#open-ranking");
    await s.waitFor('document.querySelectorAll(".rank-row").length===1');
    check(
      await ev(
        'document.getElementById("my-rank").textContent.includes("第 1 名")',
      ),
      "本人名次显示平台真实状态",
    );
    await nav("home");
    await s.click("#buy-button");
    await s.click("#fast-reveal");
    await pending();
    await s.waitFor("window.nativeCalls.length===1");
    check(
      await ev(
        'nativeState.openCount===1&&nativeCalls[0].board===1&&nativeCalls[0].score<=1000000&&localStorage.getItem("collector-vault-v1")===null',
      ),
      "原生保存和榜单提交参数",
    );
    await s.fixture(
      nativeMock +
        `window.xhs.miniTool.getRankList=async()=>{throw {errCode:1005,errMsg:'unauthorized'};};`,
    );
    await nav("mine");
    await s.click("#open-ranking");
    await s.waitFor('document.getElementById("open-ranking").disabled');
    check(
      await ev(
        'document.getElementById("rank-list").textContent.includes("暂未开放")',
      ),
      "未授权榜单正确降级",
    );
    await s.fixture("localStorage.clear();window.xhs={miniTool:{}};");
    await s.click("#buy-button");
    await s.waitFor('!!document.getElementById("unseal-button")');
    check(
      await ev(
        'localStorage.getItem("collector-vault-v1")===null&&document.getElementById("storage-notice").textContent.includes("仅保留到页面关闭")',
      ),
      "未知宿主版本使用明示内存模式",
    );
    await s.fixture(
      nativeMock +
        `window.xhs.miniTool.setStorage=async()=>{throw new Error('injected failure');};`,
    );
    await s.click("#buy-button");
    await s.waitFor(
      'document.getElementById("storage-notice").classList.contains("error")',
    );
    check(
      await ev('document.getElementById("buy-button").disabled'),
      "保存结果未知冻结交易",
    );
    await s.fixture(cloudMock);
    await s.click("#buy-button");
    await s.click("#work-back");
    await nav("mine");
    await s.click("#open-cloud");
    await s.click("#backup-cloud");
    await s.waitFor('TreasureCloud.getStatus().kind==="synced"');
    check(
      await ev(
        'cloudWriteCalls===1&&cloudRecords[0].content.state.pending.phase==="sealed"',
      ),
      "账号备份保留购买后的准确箱子",
    );
    const remote = await ev("cloudRecords");
    await s.fixture(
      cloudMock + `window.cloudRecords=${JSON.stringify(remote)};`,
    );
    await s.waitFor("!!window.nativeState&&!!nativeState.pending");
    check(
      await ev(
        "nativeState.pending.itemId===cloudRecords[0].content.state.pending.itemId",
      ),
      "新设备从账号云档恢复未完成箱",
    );
    const local = structuredClone(remote[0].content.state);
    local.profileId = "b".repeat(32);
    local.pending = null;
    local.revision++;
    await s.fixture(
      cloudMock +
        `window.cloudRecords=${JSON.stringify(remote)};records['collector-vault-v1']=JSON.stringify(${JSON.stringify(local)});`,
    );
    await nav("mine");
    await s.click("#open-cloud");
    check(
      await ev(
        'document.getElementById("backup-cloud").disabled&&TreasureCloud.getStatus().kind==="conflict"',
      ),
      "云档冲突禁止自动覆盖",
    );
    await s.click("#restore-cloud");
    await s.click("#confirm-action");
    await s.waitFor('!document.getElementById("detail-dialog").open');
    check(
      await ev(
        `JSON.parse(nativeRecords['collector-vault-v1:before-cloud']).profileId==='${local.profileId}'`,
      ),
      "恢复前保留本机备份",
    );
    await s.fixture(
      fresh() +
        `Object.defineProperty(HTMLDialogElement.prototype,'showModal',{value:undefined,configurable:true});`,
    );
    await s.click("#choose-region");
    check(
      await ev(
        'document.getElementById("detail-dialog").hasAttribute("open")&&!document.getElementById("dialog-overlay").hidden',
      ),
      "无原生dialog的降级打开",
    );
    await s.click("#close-dialog");
    check(
      await ev(
        '!document.getElementById("detail-dialog").hasAttribute("open")&&document.getElementById("dialog-overlay").hidden',
      ),
      "降级面板可关闭",
    );
    check(s.errors.length === 0, "没有未处理页面异常");
    fs.writeFileSync(
      path.join(root, "BROWSER_VALIDATION.json"),
      JSON.stringify(
        {
          passed: true,
          checks: cases.length,
          browser: "Chromium headless",
          realHostValidated: false,
          scope: "四栏目、实际触摸、连续十箱、迁移及显式模拟miniTool宿主",
          cases,
          screenshots: [
            "home",
            "work-sealed",
            "wiping",
            "sleeve",
            "result",
            "themes",
            "achievements",
            "desktop",
          ].map((x) => "previews/" + x + ".png"),
        },
        null,
        2,
      ) + "\n",
    );
    console.log("PASS ALL", cases.length);
  } catch (err) {
    await s.screenshot("browser-failure");
    console.error(err);
    process.exitCode = 1;
  } finally {
    await s.close();
  }
})();
