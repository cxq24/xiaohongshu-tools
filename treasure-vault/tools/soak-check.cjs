const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createSession, sleep } = require("./browser-session.cjs");
const root = path.resolve(__dirname, "..");
(async () => {
  const s = await createSession();
  const started = Date.now();
  const events = [];
  let boxes = 0;
  let manual = 0;
  let resumes = 0;
  try {
    await s.navigate();
    while (Date.now() - started < 600000) {
      await s.click('[data-view="home"]');
      if (((await s.saved()) || { coins: 15000 }).coins < 1000) {
        await s.click("#buy-button");
        await s.waitFor('!document.getElementById("supply-panel").hidden');
        await s.click("#commission-button");
        await s.click('[data-view="home"]');
      }
      await s.click("#buy-button");
      await s.waitFor('document.body.classList.contains("in-workbench")');
      if (boxes % 5 === 0) {
        const id = (await s.saved()).pending.itemId;
        await s.click("#work-back");
        await s.navigate();
        if (
          !(await s.evaluate(
            'document.body.classList.contains("in-workbench")',
          ))
        )
          await s.click("#buy-button");
        assert.equal((await s.saved()).pending.itemId, id);
        resumes++;
      }
      if (boxes % 4 === 0) {
        await s.click("#unseal-button");
        await s.waitFor(
          '!!document.getElementById("dust-canvas")&&!document.getElementById("object-frame").hidden',
        );
        const operation = (await s.saved()).pending.operation;
        const r = await s.evaluate(
          '(()=>{const r=document.getElementById("object-frame").getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()',
        );
        if (operation === "sleeve")
          await s.drag([
            { x: r.x + r.width / 2, y: r.y + r.height * 0.3 },
            { x: r.x + r.width / 2, y: r.y + r.height * 1.12 },
          ]);
        else {
          const pts = [];
          for (let row = 0; row < 6; row++) {
            const ys = r.y + r.height * (0.12 + row * 0.145);
            const xs = row % 2 ? [0.88, 0.12] : [0.12, 0.88];
            for (const x of xs) pts.push({ x: r.x + r.width * x, y: ys });
          }
          await s.drag(pts);
        }
        await s.waitFor('!!document.getElementById("keep-button")');
        manual++;
      } else {
        await s.click("#fast-reveal");
        await s.waitFor('!!document.getElementById("keep-button")');
      }
      const meaning = await s.evaluate(
        'document.getElementById("result-meaning").textContent',
      );
      const item = (await s.saved()).pending.itemId;
      const stock = (await s.saved()).inventory[item].stock;
      await s.click(stock > 1 ? "#sell-button" : "#keep-button");
      await s.waitFor('!!document.getElementById("continue-button")');
      await s.click("#continue-button");
      boxes++;
      if (boxes % 3 === 0) {
        await s.click('[data-view="cabinet"]');
        await s.click('[data-cabinet="themes"]');
        if (boxes === 3) await s.screenshot("themes");
      }
      if (boxes % 5 === 0) {
        await s.click('[data-view="achievements"]');
        const id = await s.evaluate(
          '(()=>{const e=document.querySelector("[data-claim]:not([disabled])");return e&&e.getAttribute("data-claim")})()',
        );
        if (id) await s.click('[data-claim="' + id + '"]');
      }
      if (boxes % 7 === 0) {
        await s.click('[data-view="mine"]');
        if (await s.evaluate('document.getElementById("mine-overview").hidden'))
          await s.click(".mine-panel:not([hidden]) [data-mine-back]");
        await s.click("#open-cloud");
        await s.click('[data-view="home"]');
      }
      assert.equal(
        await s.evaluate(
          'TreasureEngine.validate(JSON.parse(localStorage.getItem("collector-vault-v1")))',
        ),
        true,
      );
      events.push({
        box: boxes,
        elapsedSeconds: Math.round((Date.now() - started) / 1000),
        item,
        meaning,
        coins: (await s.saved()).coins,
      });
      console.log("box", boxes, events[events.length - 1]);
      await sleep(
        Math.min(18000, Math.max(1, 600000 - (Date.now() - started))),
      );
    }
    const state = await s.saved();
    assert.ok(Date.now() - started >= 600000);
    assert.ok(boxes >= 10);
    assert.deepEqual(s.errors, []);
    const report = {
      passed: true,
      mode: "真实墙钟时间的自动浏览器试玩；未经人工玩家评测",
      elapsedSeconds: (Date.now() - started) / 1000,
      boxes,
      manualOperations: manual,
      resumeChecks: resumes,
      clicks: s.taps(),
      averageClicksPerBox: s.taps() / boxes,
      finalCoins: state.coins,
      finalReputation: state.reputation,
      discoveredKinds: Object.keys(state.inventory).length,
      themeComplete: !!state.journal.completedThemes["daily-trio"],
      errors: s.errors,
      events,
      observations: [
        "操作路径覆盖购买、实际手势、快速鉴定、去向确认、回执、主题、成就、账号存档入口和刷新续箱。",
        "普通物品可增加历史主题进度；重复物品出售回收金币，仍保留图鉴。",
        "熟练后的快速流程仍需购买、鉴定、去向、继续四次点击；手动流程额外需要拆封与手势。",
        "脚本按预定策略操作，不能据此判断真实玩家是否理解目标、感到有趣或愿意继续。",
      ],
    };
    fs.writeFileSync(
      path.join(root, "SOAK_VALIDATION.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    console.log("PASS soak", report.elapsedSeconds, boxes);
  } catch (error) {
    await s.screenshot("soak-failure");
    console.error(error);
    process.exitCode = 1;
  } finally {
    await s.close();
  }
})();
