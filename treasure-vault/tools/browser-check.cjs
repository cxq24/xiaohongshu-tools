const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vault-browser-"));
fs.mkdirSync(path.join(profile, "config"));
fs.mkdirSync(path.join(profile, "cache"));
const log = fs.openSync(path.join(profile, "browser.log"), "w");
const browser = spawn(
  "chromium",
  [
    "--headless",
    "--no-sandbox",
    "--disable-background-networking",
    "--no-first-run",
    "--user-data-dir=" + path.join(profile, "browser"),
    "--remote-debugging-port=0",
    "about:blank",
  ],
  {
    env: {
      ...process.env,
      XDG_CONFIG_HOME: path.join(profile, "config"),
      XDG_CACHE_HOME: path.join(profile, "cache"),
    },
    stdio: ["ignore", log, log],
  },
);
const sleep = (duration) =>
  new Promise((resolve) => setTimeout(resolve, duration));
const errors = [];
let ws;
let injection;
let checks = 0;

async function main() {
  const portFile = path.join(profile, "browser/DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i += 1) await sleep(100);
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  const [tab] = await (
    await fetch(`http://127.0.0.1:${port}/json/list`)
  ).json();
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) =>
    ws.addEventListener("open", resolve, { once: true }),
  );
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    if (response.method === "Runtime.exceptionThrown")
      errors.push(response.params.exceptionDetails.text);
    const task = pending.get(response.id);
    if (!task) return;
    pending.delete(response.id);
    clearTimeout(task.timer);
    if (response.error) task.reject(new Error(JSON.stringify(response.error)));
    else task.resolve(response.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const nextId = ++id;
      const timer = setTimeout(() => {
        pending.delete(nextId);
        reject(new Error("CDP timeout " + method));
      }, 12000);
      pending.set(nextId, { resolve, reject, timer });
      ws.send(JSON.stringify({ id: nextId, method, params }));
    });
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) {
      const page = await send("Runtime.evaluate", {
        expression: "location.href + ' / ' + document.title",
        returnByValue: true,
      });
      throw new Error(
        JSON.stringify(response.exceptionDetails) +
          " PAGE " +
          page.result.value,
      );
    }
    return response.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 80; i += 1) {
      if (await evaluate(expression)) return;
      await sleep(75);
    }
    throw new Error("Timed out waiting for " + expression);
  };
  const click = (selector) =>
    evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const saved = () =>
    evaluate(`JSON.parse(localStorage.getItem('collector-vault-v1'))`);
  const check = (condition, description) => {
    assert.ok(condition, description);
    checks += 1;
  };
  const navigate = async () => {
    await send("Page.navigate", { url: "http://127.0.0.1:3000/" });
    await waitFor(
      `document.getElementById('coins') && document.getElementById('coins').textContent !== '—'`,
    );
  };
  const fixture = async (source) => {
    if (injection)
      await send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: injection,
      });
    const result = await send("Page.addScriptToEvaluateOnNewDocument", {
      source,
    });
    injection = result.identifier;
    await navigate();
  };

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1360,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await navigate();
  await waitFor(`document.images[0].complete`);
  await sleep(350);
  fs.mkdirSync(path.join(root, "previews"), { recursive: true });
  let capture = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    path.join(root, "previews/desktop.png"),
    Buffer.from(capture.data, "base64"),
  );
  check(
    await evaluate(`document.querySelectorAll('.stage').length === 6`),
    "six stages",
  );
  check(
    await evaluate(`document.querySelectorAll('.stage.locked').length === 5`),
    "five initially locked stages",
  );
  check(
    await evaluate(`document.getElementById('ranking-tab').hidden`),
    "browser has no invented leaderboard",
  );
  await click("#probability-button");
  check(
    await evaluate(
      `document.querySelectorAll('.probability-table tr').length === 9`,
    ),
    "all eight probabilities shown",
  );
  await click("#close-dialog");
  await click("#buy-button");
  await waitFor(
    `!!document.getElementById('unseal-button') && !document.getElementById('unseal-button').disabled`,
  );
  const purchased = await saved();
  check(
    purchased.coins === 14000 && purchased.pending.phase === "sealed",
    "purchase paid and result persisted",
  );
  await navigate();
  await waitFor(`!!document.getElementById('unseal-button')`);
  check(
    (await saved()).pending.itemId === purchased.pending.itemId,
    "reload preserves exact result",
  );
  await click("#unseal-button");
  await waitFor(
    `!!document.getElementById('appraise-button') && !document.getElementById('appraise-button').disabled`,
  );
  await evaluate(
    `document.getElementById('appraise-button').click(); document.getElementById('appraise-button').click();`,
  );
  await waitFor(
    `!!document.getElementById('sell-button') && !document.getElementById('sell-button').disabled`,
  );
  const revealed = await saved();
  check(revealed.openCount === 1, "double click appraises once");
  check(
    revealed.inventory[revealed.pending.itemId].found === 1,
    "single inventory credit",
  );
  await click("#sell-button");
  await waitFor(
    `!!document.getElementById('buy-button') && !document.getElementById('buy-button').disabled`,
  );
  const sold = await saved();
  check(
    sold.pending === null && sold.reputation === revealed.reputation,
    "sale preserves reputation and clears result",
  );
  check(
    sold.inventory[revealed.pending.itemId].stock === 0,
    "sale consumes inventory once",
  );
  await click('[data-view="collection"]');
  check(
    await evaluate(
      `document.querySelectorAll('.collection-card').length === 48`,
    ),
    "all item visuals in collection",
  );
  await evaluate(
    `document.getElementById('filter-stage').value='stage-2'; document.getElementById('filter-stage').dispatchEvent(new Event('change'));`,
  );
  check(
    await evaluate(
      `document.querySelectorAll('.collection-card').length === 8`,
    ),
    "region filter selects the correct eight items",
  );
  await evaluate(
    `document.getElementById('filter-rarity').value='hidden'; document.getElementById('filter-rarity').dispatchEvent(new Event('change'));`,
  );
  check(
    await evaluate(
      `document.querySelectorAll('.collection-card').length === 2 && document.querySelectorAll('.card-badge.legendary-item').length === 1`,
    ),
    "rarity filter includes both hidden grades",
  );
  await click('[data-stock-filter="stock"]');
  check(
    await evaluate(
      `!document.getElementById('collection-empty').hidden && document.getElementById('collection-grid').hidden`,
    ),
    "empty inventory filter has a recovery state",
  );
  await click("#clear-filters");
  check(
    await evaluate(
      `document.querySelectorAll('.collection-card').length === 48 && document.getElementById('filter-stage').value === 'all'`,
    ),
    "clear filters restores complete collection",
  );
  await click(".collection-card");
  check(
    await evaluate(
      `document.body.style.overflow === 'hidden' && document.getElementById('sheet-title').textContent.length > 0`,
    ),
    "detail dialog names its content and locks background scroll",
  );
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  check(
    await evaluate(
      `!document.getElementById('detail-dialog').open && document.body.style.overflow === '' && document.activeElement.classList.contains('collection-card')`,
    ),
    "escape closes detail and restores focus to its card",
  );
  await click('[data-view="explore"]');
  await click("#commission-button");
  await waitFor(`document.getElementById('commission-button').disabled`);
  check(
    (await saved()).commissionCount === 1,
    "commission credited once and cooldown active",
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await sleep(200);
  check(
    await evaluate(`document.documentElement.scrollWidth <= innerWidth`),
    "mobile has no horizontal page overflow",
  );
  check(
    await evaluate(
      `document.getElementById('buy-button').getBoundingClientRect().bottom < document.querySelector('.main-nav').getBoundingClientRect().top`,
    ),
    "mobile purchase action is visible above bottom navigation",
  );
  await evaluate(`document.getElementById('toast').hidden = true`);
  capture = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    path.join(root, "previews/mobile.png"),
    Buffer.from(capture.data, "base64"),
  );

  await click("#buy-button");
  await waitFor(
    `!!document.getElementById('unseal-button') && !document.getElementById('unseal-button').disabled`,
  );
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  });
  await evaluate(
    `document.getElementById('chest-button').scrollIntoView({block:'center'})`,
  );
  const position = await evaluate(
    `(() => { const box = document.getElementById('chest-button').getBoundingClientRect(); return {x: box.x + box.width/2, y: box.y + box.height/2}; })()`,
  );
  const touch = async (points, y = position.y) => {
    await send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: points[0], y }],
    });
    for (const x of points.slice(1)) {
      await send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y }],
      });
    }
    await send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  };
  await send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: position.x - 20, y: position.y }],
  });
  await send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: position.x + 15, y: position.y }],
  });
  check(
    await evaluate(
      `document.getElementById('seal-strip').style.transform !== '' && Number(document.getElementById('interaction-meter').getAttribute('aria-valuenow')) > 0`,
    ),
    "seal strip follows touch and displays progress",
  );
  await send("Input.dispatchTouchEvent", {
    type: "touchCancel",
    touchPoints: [],
  });
  check(
    await evaluate(
      `document.getElementById('seal-strip').style.transform === '' && document.getElementById('interaction-meter').getAttribute('aria-valuenow') === '0'`,
    ),
    "cancelled seal gesture resets without opening",
  );
  await touch([
    position.x - 60,
    position.x - 20,
    position.x + 30,
    position.x + 60,
  ]);
  await waitFor(
    `!!document.getElementById('appraise-button') && !document.getElementById('appraise-button').disabled`,
  );
  check(
    (await saved()).pending.phase === "dust",
    "touch gesture unseals chest",
  );
  for (const dy of [-65, -30, 5, 40, 75]) {
    if ((await saved()).pending.phase !== "dust") break;
    const dust = await evaluate(
      `(() => { const box = document.getElementById('dust-canvas').getBoundingClientRect(); return {x: box.x+box.width/2, y:box.y+box.height/2}; })()`,
    );
    await touch(
      [dust.x - 85, dust.x - 35, dust.x + 35, dust.x + 85],
      dust.y + dy,
    );
    if (dy === -65) {
      check(
        await evaluate(
          `(() => { const data = document.getElementById('dust-canvas').getContext('2d').getImageData(0,0,260,260).data; return data.some((value,index) => index%4===3 && value < 32); })()`,
        ),
        "touch actually erases dust pixels",
      );
      capture = await send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      fs.writeFileSync(
        path.join(root, "previews/wiping.png"),
        Buffer.from(capture.data, "base64"),
      );
    }
  }
  await waitFor(
    `!!document.getElementById('sell-button') && !document.getElementById('sell-button').disabled`,
  );
  check(
    (await saved()).openCount === 2,
    "touch rubbing appraises exactly once",
  );
  check(
    await evaluate(
      `document.getElementById('reward-value').textContent.length > 0 && document.getElementById('reward-reputation').textContent.startsWith('+')`,
    ),
    "appraisal prominently shows value and reputation",
  );
  check(
    await evaluate(
      `document.getElementById('actions').getBoundingClientRect().bottom <= document.querySelector('.main-nav').getBoundingClientRect().top - 8`,
    ),
    "appraisal actions are kept above bottom navigation",
  );
  await sleep(650);
  capture = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    path.join(root, "previews/discovery.png"),
    Buffer.from(capture.data, "base64"),
  );
  await click("#keep-button");
  await waitFor(`!!document.getElementById('buy-button')`);
  check(
    Object.values((await saved()).inventory).some((item) => item.stock > 0),
    "keeping item retains sellable stock",
  );
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });

  await click('[data-view="collection"]');
  await sleep(250);
  await evaluate(`document.getElementById('toast').hidden = true`);
  capture = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    path.join(root, "previews/collection.png"),
    Buffer.from(capture.data, "base64"),
  );
  await evaluate(`(() => {
    const progress = JSON.parse(localStorage.getItem('collector-vault-v1'));
    const id = Object.keys(progress.inventory).find(id => progress.inventory[id].stock > 0);
    const item = TreasureCatalog.items.find(item => item.id === id);
    Array.from(document.querySelectorAll('.collection-card')).find(card => card.getAttribute('aria-label').startsWith(item.name + '，')).click();
  })()`);
  await sleep(300);
  check(
    await evaluate(
      `Math.abs(document.getElementById('detail-dialog').getBoundingClientRect().bottom - innerHeight) < 2`,
    ),
    "mobile item details open as a bottom sheet",
  );
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
    modifiers: 8,
  });
  check(
    await evaluate(
      `document.activeElement === document.querySelector('#dialog-body .primary')`,
    ),
    "shift tab wraps focus to enabled sheet action",
  );
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
  });
  check(
    await evaluate(
      `document.activeElement === document.getElementById('close-dialog')`,
    ),
    "tab stays inside sheet",
  );
  capture = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    path.join(root, "previews/item-detail.png"),
    Buffer.from(capture.data, "base64"),
  );
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 1,
  });
  const dragSheet = async (distance, cancel = false) => {
    const handle = await evaluate(
      `(() => {const r=document.getElementById('sheet-handle').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+12};})()`,
    );
    await send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [handle],
    });
    await send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: handle.x, y: handle.y + distance }],
    });
    await send("Input.dispatchTouchEvent", {
      type: cancel ? "touchCancel" : "touchEnd",
      touchPoints: [],
    });
    await sleep(220);
  };
  await dragSheet(45, true);
  check(
    await evaluate(
      `document.getElementById('detail-dialog').open && document.getElementById('detail-dialog').style.transform === ''`,
    ),
    "cancelled sheet drag returns to open position",
  );
  await dragSheet(115);
  check(
    await evaluate(
      `!document.getElementById('detail-dialog').open && document.body.style.overflow === ''`,
    ),
    "downward sheet drag dismisses and unlocks page",
  );
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await click('[data-view="explore"]');

  await evaluate(`(() => {
    let progress = TreasureEngine.initialState();
    for (let index=0; index<14; index++) {
      progress = TreasureEngine.purchase(progress,'stage-1',0);
      progress = TreasureEngine.unseal(progress);
      progress = TreasureEngine.appraise(progress);
      progress = TreasureEngine.settle(progress,true);
    }
    localStorage.setItem('collector-vault-v1', JSON.stringify(progress));
  })()`);
  await navigate();
  check(
    await evaluate(`document.querySelectorAll('.stage.locked').length === 5`),
    "fourteen finds still keep advanced area locked",
  );
  await evaluate(`TreasureEngine.randomRoll = () => 9999`);
  await click("#buy-button");
  await waitFor(
    `!!document.getElementById('unseal-button') && !document.getElementById('unseal-button').disabled`,
  );
  await click("#unseal-button");
  await waitFor(
    `!!document.getElementById('appraise-button') && !document.getElementById('appraise-button').disabled`,
  );
  await click("#appraise-button");
  await waitFor(
    `!!document.getElementById('keep-button') && !document.getElementById('keep-button').disabled`,
  );
  check(
    (await saved()).coins === 32000 && (await saved()).openCount === 15,
    "fifteenth appraisal grants unlock funds once",
  );
  check(
    await evaluate(
      `document.getElementById('discovery').classList.contains('is-hidden') && document.getElementById('rarity').textContent === '典藏隐藏'`,
    ),
    "legendary hidden result has distinct visual treatment",
  );
  await sleep(750);
  await evaluate(`document.getElementById('toast').hidden = true`);
  capture = await send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  fs.writeFileSync(
    path.join(root, "previews/hidden-result.png"),
    Buffer.from(capture.data, "base64"),
  );
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  check(
    await evaluate(
      `getComputedStyle(document.getElementById('discovered-art')).animationDuration === '0s'`,
    ),
    "reduced motion disables reveal animation",
  );
  await send("Emulation.setEmulatedMedia", { features: [] });
  await click("#keep-button");
  await waitFor(`!!document.getElementById('buy-button')`);
  await click("#stages .stage:nth-child(2)");
  check(
    await evaluate(
      `document.getElementById('stage-label').textContent === '光影档案'`,
    ),
    "newly unlocked stage enters through normal UI",
  );
  check(
    (await saved()).coins === 32000,
    "keeping prize does not repeat unlock reward",
  );

  const nativeMock = `
    localStorage.clear();
    window.nativeCalls = [];
    const records = {};
    window.xhs = {launchOptions: {miniToolEnv: {buildVersion: 9510001}}, miniTool: {
      getStorageInfo: async () => ({keys: Object.keys(records)}),
      getStorage: async ({key}) => ({data: records[key]}),
      setStorage: async ({key, data}) => {records[key] = data; window.nativeState = JSON.parse(data); return {errMsg:'setStorage:ok'};},
      submitScore: async options => {nativeCalls.push(options); return {score: options.score};},
      getRankList: async () => ({data: [{rank:1,score:1234,nickname:'测试藏家'}]}),
      getMyRank: async () => ({status:'EXACT',rank:1,score:1234})
    }};`;
  await fixture(nativeMock);
  check(
    await evaluate(`!document.getElementById('ranking-tab').hidden`),
    "supported host exposes rank entry",
  );
  await click("#buy-button");
  await waitFor(
    `!!document.getElementById('unseal-button') && !document.getElementById('unseal-button').disabled`,
  );
  await click("#unseal-button");
  await waitFor(
    `!!document.getElementById('appraise-button') && !document.getElementById('appraise-button').disabled`,
  );
  await click("#appraise-button");
  await waitFor(`window.nativeCalls.length === 1`);
  check(
    await evaluate(
      `window.nativeState.openCount === 1 && localStorage.getItem('collector-vault-v1') === null`,
    ),
    "host saves only through native API",
  );
  check(
    await evaluate(
      `window.nativeCalls[0].board === 1 && window.nativeCalls[0].score <= 1000000`,
    ),
    "rank score fits documented API",
  );
  await click('[data-view="ranking"]');
  await waitFor(`document.querySelectorAll('.rank-row').length === 1`);
  check(
    await evaluate(
      `document.getElementById('my-rank').textContent.includes('第 1 名')`,
    ),
    "platform my-rank state rendered",
  );
  await fixture(
    nativeMock +
      `window.xhs.miniTool.getRankList = async () => {throw {errCode:1005,errMsg:'unauthorized'};};`,
  );
  await click("#ranking-tab");
  await waitFor(`document.getElementById('ranking-tab').hidden`);
  check(
    await evaluate(
      `document.getElementById('rank-list').textContent.includes('暂未开放')`,
    ),
    "authorization denial hides rank entry",
  );
  await fixture(`localStorage.clear(); window.xhs = {miniTool:{}};`);
  await click("#buy-button");
  await waitFor(`!!document.getElementById('unseal-button')`);
  check(
    await evaluate(`localStorage.getItem('collector-vault-v1') === null`),
    "unknown host version never falls back to browser storage",
  );
  check(
    await evaluate(
      `document.getElementById('storage-notice').textContent.includes('仅保留到页面关闭')`,
    ),
    "memory mode clearly reported",
  );

  // 写入拒绝后冻结操作，避免不确定的扣款被重做。
  await fixture(
    nativeMock +
      `window.xhs.miniTool.setStorage = async () => {throw new Error('injected storage failure');};`,
  );
  await click("#buy-button");
  await waitFor(
    `document.getElementById('storage-notice').classList.contains('error')`,
  );
  check(
    await evaluate(`document.getElementById('buy-button').disabled`),
    "unconfirmed native write freezes mutations",
  );

  const cloudMock =
    nativeMock +
    `
    window.nativeRecords = records;
    window.cloudRecords = [];
    window.cloudWriteCalls = 0;
    window.xhs.miniTool.queryCloudStorage = async () => ({items:JSON.parse(JSON.stringify(window.cloudRecords))});
    window.xhs.miniTool.addCloudStorage = async ({items}) => {
      window.cloudWriteCalls++;
      const id = '000000000000000000000001';
      window.cloudRecords.push({id,collection:'collector_vault_profiles_v1',content:JSON.parse(JSON.stringify(items[0].content))});
      return {data:[{id,status:'SUCCESS'}]};
    };
    window.xhs.miniTool.updateCloudStorage = async ({items}) => {
      window.cloudWriteCalls++;
      window.cloudRecords[0].content = JSON.parse(JSON.stringify(items[0].content));
      return {data:[{id:items[0].id,status:'SUCCESS'}]};
    };
  `;
  await fixture(cloudMock);
  check(
    await evaluate(`!document.getElementById('account-tab').hidden`),
    "authorized cloud account entry shown",
  );
  await click("#buy-button");
  await waitFor(
    `!!document.getElementById('unseal-button') && !document.getElementById('unseal-button').disabled`,
  );
  await click("#account-tab");
  await click("#backup-cloud");
  await waitFor(`TreasureCloud.getStatus().kind === 'synced'`);
  check(
    await evaluate(
      `window.cloudWriteCalls === 1 && window.cloudRecords[0].content.state.pending.phase === 'sealed'`,
    ),
    "cloud UI backs up exact purchased result",
  );
  const remoteRecords = await evaluate(`window.cloudRecords`);
  await fixture(
    cloudMock + `window.cloudRecords = ${JSON.stringify(remoteRecords)};`,
  );
  await waitFor(`!!document.getElementById('unseal-button')`);
  check(
    await evaluate(
      `JSON.parse(window.nativeRecords['collector-vault-v1']).pending.itemId === window.cloudRecords[0].content.state.pending.itemId`,
    ),
    "fresh device restores pending result from cloud",
  );

  const localProgress = structuredClone(remoteRecords[0].content.state);
  localProgress.profileId = "b".repeat(32);
  localProgress.pending = null;
  localProgress.revision += 1;
  await fixture(
    cloudMock +
      `window.cloudRecords = ${JSON.stringify(remoteRecords)}; records['collector-vault-v1'] = JSON.stringify(${JSON.stringify(localProgress)});`,
  );
  await click("#account-tab");
  check(
    await evaluate(
      `document.getElementById('backup-cloud').disabled && TreasureCloud.getStatus().kind === 'conflict'`,
    ),
    "conflicting cloud profile cannot be overwritten by backup button",
  );
  await click("#restore-cloud");
  check(
    await evaluate(
      `document.getElementById('detail-dialog').open && !!document.getElementById('confirm-restore')`,
    ),
    "restoring a different profile requires explicit in-game choice",
  );
  await click("#confirm-restore");
  await waitFor(`!document.getElementById('detail-dialog').open`);
  check(
    await evaluate(
      `JSON.parse(window.nativeRecords['collector-vault-v1:before-cloud']).profileId === '${localProgress.profileId}'`,
    ),
    "cloud restore preserves previous local recovery copy",
  );
  await send("Emulation.setDeviceMetricsOverride", {
    width: 320,
    height: 780,
    deviceScaleFactor: 1,
    mobile: true,
  });
  check(
    await evaluate(`document.documentElement.scrollWidth <= innerWidth`),
    "320px host layout fits all account controls",
  );
  await fixture(
    `localStorage.clear(); Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {value:undefined,configurable:true});`,
  );
  await click("#probability-button");
  check(
    await evaluate(
      `document.getElementById('detail-dialog').hasAttribute('open') && !document.getElementById('dialog-overlay').hidden`,
    ),
    "dialog fallback opens without native showModal",
  );
  await click("#close-dialog");
  check(
    await evaluate(
      `!document.getElementById('detail-dialog').hasAttribute('open') && document.getElementById('dialog-overlay').hidden`,
    ),
    "dialog fallback closes and removes overlay",
  );
  check(errors.length === 0, "no unhandled JavaScript errors");
  const report = {
    checks,
    passed: true,
    browser: "Chromium headless",
    realHostValidated: false,
    scope: "browser UI plus explicitly mocked miniTool calls",
    screenshots: [
      "previews/desktop.png",
      "previews/mobile.png",
      "previews/discovery.png",
      "previews/wiping.png",
      "previews/hidden-result.png",
      "previews/collection.png",
      "previews/item-detail.png",
    ],
  };
  fs.writeFileSync(
    path.join(root, "BROWSER_VALIDATION.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    if (ws) ws.close();
    browser.kill("SIGTERM");
    fs.closeSync(log);
  });
