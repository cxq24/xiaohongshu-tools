const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
async function createSession(options = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vault-v4-browser-"));
  fs.mkdirSync(path.join(profile, "config"));
  fs.mkdirSync(path.join(profile, "cache"));
  const log = fs.openSync(path.join(profile, "browser.log"), "w");
  const process = spawn(
    "chromium",
    [
      "--headless",
      "--no-sandbox",
      "--no-first-run",
      "--disable-background-networking",
      "--user-data-dir=" + path.join(profile, "browser"),
      "--remote-debugging-port=0",
      "about:blank",
    ],
    {
      env: {
        ...global.process.env,
        XDG_CONFIG_HOME: path.join(profile, "config"),
        XDG_CACHE_HOME: path.join(profile, "cache"),
      },
      stdio: ["ignore", log, log],
    },
  );
  const portFile = path.join(profile, "browser/DevToolsActivePort");
  for (let attempt = 0; attempt < 100 && !fs.existsSync(portFile); attempt++)
    await sleep(100);
  if (!fs.existsSync(portFile)) {
    process.kill();
    throw new Error("Chromium did not start");
  }
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  const [tab] = await (
    await fetch("http://127.0.0.1:" + port + "/json/list")
  ).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) =>
    socket.addEventListener("open", resolve, { once: true }),
  );
  const pending = new Map();
  const errors = [];
  let nextId = 0;
  let injection = null;
  let taps = 0;
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    if (response.method === "Runtime.exceptionThrown")
      errors.push(
        response.params.exceptionDetails.exception?.description ||
          response.params.exceptionDetails.text,
      );
    const task = pending.get(response.id);
    if (!task) return;
    pending.delete(response.id);
    clearTimeout(task.timer);
    if (response.error) task.reject(new Error(JSON.stringify(response.error)));
    else task.resolve(response.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("CDP timeout " + method));
      }, 12000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  async function evaluate(expression) {
    const response = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails)
      throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  async function waitFor(expression, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await sleep(60);
    }
    throw new Error("Timed out waiting for " + expression);
  }
  async function click(selector) {
    const literal = JSON.stringify(selector);
    await waitFor(
      `(() => {const e=document.querySelector(${literal});return e&&!e.disabled&&e.getClientRects().length>0;})()`,
    );
    taps++;
    await evaluate(
      `document.querySelector(${literal}).focus();document.querySelector(${literal}).click();`,
    );
  }
  async function navigate() {
    const oldOrigin = await evaluate("performance.timeOrigin");
    await send("Page.navigate", { url: "http://127.0.0.1:3000/" });
    await waitFor("performance.timeOrigin!==" + oldOrigin);
    await waitFor(
      `document.getElementById('coins')&&document.getElementById('coins').textContent!=='—'`,
    );
  }
  async function fixture(source) {
    if (injection)
      await send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: injection,
      });
    injection = (
      await send("Page.addScriptToEvaluateOnNewDocument", { source })
    ).identifier;
    await navigate();
  }
  async function viewport(width, height) {
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 700,
    });
  }
  async function screenshot(name) {
    await evaluate(`document.getElementById('toast').hidden=true`);
    await sleep(200);
    const image = await send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    const output = path.join(__dirname, "..", "previews", name + ".png");
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, Buffer.from(image.data, "base64"));
    return output;
  }
  async function drag(points, cancel = false) {
    await send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 1,
    });
    await send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [points[0]],
    });
    for (const point of points.slice(1))
      await send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [point],
      });
    await send("Input.dispatchTouchEvent", {
      type: cancel ? "touchCancel" : "touchEnd",
      touchPoints: [],
    });
  }
  async function close() {
    socket.close();
    process.kill("SIGTERM");
    fs.closeSync(log);
  }
  await send("Runtime.enable");
  await send("Page.enable");
  await viewport(options.width || 390, options.height || 844);
  return {
    send,
    evaluate,
    waitFor,
    click,
    navigate,
    fixture,
    viewport,
    screenshot,
    drag,
    close,
    errors,
    sleep,
    taps: () => taps,
    saved: () =>
      evaluate(`JSON.parse(localStorage.getItem('collector-vault-v1'))`),
  };
}
module.exports = { createSession, sleep };
