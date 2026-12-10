/**
 * Google QR SMS Auto - Background Service Worker v2.5
 * Based on: https://github.com/havenicec/google-qr-sms-helper (MIT, havenicec)
 * v2.5: 回归原项目纯 service-worker 的 RPC/consent 流程（移除 MAIN world RPC 指纹不一致问题），
 *       仅保留真正必要的修复：TL 从 begin URL 参数提取 + g.co 解析兜底 + 失败时输出真实服务端响应诊断。
 */
const IPAD_MINI_UA = "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const CONSOLE_AUTO_URL = "https://console.cloud.google.com/?cloudshell=true&auto_qr_sms=1";

const IPAD_HEADERS = [
  { header: "User-Agent", operation: "set", value: IPAD_MINI_UA },
  { header: "Sec-CH-UA", operation: "remove" },
  { header: "Sec-CH-UA-Mobile", operation: "remove" },
  { header: "Sec-CH-UA-Platform", operation: "remove" },
  { header: "Sec-CH-UA-Platform-Version", operation: "remove" },
  { header: "Sec-CH-UA-Model", operation: "remove" },
  { header: "Sec-CH-UA-Full-Version-List", operation: "remove" },
  { header: "Sec-CH-UA-Arch", operation: "remove" },
  { header: "Sec-CH-UA-Bitness", operation: "remove" }
];
const IPHONE_HEADERS = [
  { header: "User-Agent", operation: "set", value: IPHONE_UA },
  { header: "Sec-CH-UA", operation: "remove" },
  { header: "Sec-CH-UA-Mobile", operation: "remove" },
  { header: "Sec-CH-UA-Platform", operation: "remove" },
  { header: "Sec-CH-UA-Platform-Version", operation: "remove" },
  { header: "Sec-CH-UA-Model", operation: "remove" },
  { header: "Sec-CH-UA-Full-Version-List", operation: "remove" }
];
const RES_TYPES = ["main_frame", "sub_frame", "xmlhttprequest", "other"];

function setupRules() {
  chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1, 2, 3, 4, 5, 6],
    addRules: [
      { id: 1, priority: 1, action: { type: "modifyHeaders", requestHeaders: IPAD_HEADERS }, condition: { urlFilter: "||accounts.google.com/challenge/*", resourceTypes: RES_TYPES } },
      { id: 3, priority: 1, action: { type: "modifyHeaders", requestHeaders: IPAD_HEADERS }, condition: { urlFilter: "||accounts.google.com/uplevelingstep/*", resourceTypes: RES_TYPES } },
      { id: 4, priority: 1, action: { type: "modifyHeaders", requestHeaders: IPAD_HEADERS }, condition: { urlFilter: "||accounts.google.com/_/IdvUplevelingUi/*", resourceTypes: RES_TYPES } },
      { id: 2, priority: 10, action: { type: "modifyHeaders", requestHeaders: IPHONE_HEADERS }, condition: { urlFilter: "||accounts.google.com/devicephoneverification/*", resourceTypes: RES_TYPES } },
      { id: 5, priority: 10, action: { type: "modifyHeaders", requestHeaders: IPHONE_HEADERS }, condition: { urlFilter: "||accounts.google.com/_/DevicePhoneVerificationUi/*", resourceTypes: RES_TYPES } }
    ]
  });
}

chrome.runtime.onInstalled.addListener(setupRules);
chrome.runtime.onStartup.addListener(setupRules);
setupRules();

chrome.action.onClicked.addListener(async (tab) => {
  await chrome.storage.local.set({ autoRunEnabled: true, autoRunStartedAt: Date.now() });
  if (tab && tab.id && tab.url && !tab.url.startsWith("chrome://") && !tab.url.startsWith("edge://")) {
    await chrome.tabs.update(tab.id, { url: CONSOLE_AUTO_URL });
  } else {
    await chrome.tabs.create({ url: CONSOLE_AUTO_URL });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "downgradeQr") {
    const tabId = sender.tab ? sender.tab.id : null;
    handleDowngrade(msg.qrUrl, tabId, msg.pageUrl || "", msg.fullUrl || "", msg.pageTl || "", msg.pageDsh || "", msg.pageAt || "").then(sendResponse).catch(err => {
      sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
    });
    return true;
  }
  if (msg.action === "startAutoFlow") {
    chrome.storage.local.set({ autoRunEnabled: true, autoRunStartedAt: Date.now() }).then(() => {
      if (sender.tab && sender.tab.id) chrome.tabs.update(sender.tab.id, { url: CONSOLE_AUTO_URL });
      else chrome.tabs.create({ url: CONSOLE_AUTO_URL });
      sendResponse({ ok: true });
    });
    return true;
  }
});

function extractParams(html, pageUrl) {
  let at = "", dsh = "", tl = "";

  const atM = html.match(/"SNlM0e"\s*:\s*"([^"]+)"/) || html.match(/SNlM0e\\x22:\\x22([^\\]+)/);
  if (atM) at = atM[1];

  const dshM = html.match(/"Qzxixc"\s*:\s*"([^"]+)"/) || html.match(/Qzxixc\\x22:\\x22([^\\]+)/) || html.match(/dsh=([A-Za-z0-9_.-]{10,})/);
  if (dshM) dsh = dshM[1];

  const ds0 = html.match(/key:\s*['"]ds:0['"][^\}]*data:\s*\[\s*"([^"]+)"\]/);
  if (ds0) tl = ds0[1];
  if (!tl) { const m = html.match(/ADG-[A-Za-z0-9_-]+/); if (m) tl = m[0]; }
  if (!tl) { const m = html.match(/"tl"\s*:\s*"([^"]{5,})"/); if (m) tl = m[1]; }
  if (!tl) { const m = html.match(/tl=([A-Za-z0-9_.-]{5,})/); if (m) tl = m[1]; }
  if (!tl && pageUrl) { try { const t = new URL(pageUrl).searchParams.get("tl"); if (t) tl = t; } catch (e) {} }

  return { at, dsh, tl };
}

// ---- g.co 短链解析：优先原项目做法（SW fetch 跟随重定向，返回的最终 URL / HTML 里找 begin），再用 MAIN world / 隐藏标签页兜底 ----
async function resolveShortUrlSW(qrUrl) {
  try {
    const r = await fetch(qrUrl, { credentials: "include" });
    if (r.url && r.url.includes("devicephoneverification")) return r.url;
    const html = await r.text();
    const m = html.match(/devicephoneverification\/begin\?[^"'\s<>]+/);
    if (m) return "https://accounts.google.com/" + m[0].replace(/\\u003d/g, "=").replace(/\\u0026/g, "&").replace(/&quot;.*$/, "");
    if (r.url && r.url.includes("accounts.google.com")) return r.url;
  } catch (e) {}
  return "";
}

async function resolveInMainWorld(tabId, url) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId }, world: "MAIN",
      func: async (u) => { try { const r = await fetch(u, { credentials: "include", redirect: "follow" }); return r.url || ""; } catch (e) { return ""; } },
      args: [url]
    });
    return (results && results[0] && results[0].result) || "";
  } catch (e) { return ""; }
}

async function resolveViaTab(gcoUrl) {
  return new Promise(async (resolve) => {
    let done = false;
    try {
      const tab = await chrome.tabs.create({ url: gcoUrl, active: false });
      const check = async () => {
        if (done) return;
        try {
          const info = await chrome.tabs.get(tab.id);
          if (info.url && info.url.includes("accounts.google.com")) { done = true; chrome.tabs.remove(tab.id).catch(() => {}); resolve(info.url); }
          else if (!done) setTimeout(check, 500);
        } catch (e) { if (!done) { done = true; resolve(""); } }
      };
      setTimeout(check, 1500);
      setTimeout(() => { if (!done) { done = true; chrome.tabs.remove(tab.id).catch(() => {}); resolve(""); } }, 10000);
    } catch (e) { resolve(""); }
  });
}

async function fetchInMainWorld(tabId, url) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId }, world: "MAIN",
      func: async (u) => { try { const r = await fetch(u, { credentials: "include" }); return { text: await r.text(), url: r.url }; } catch (e) { return { text: "", url: "" }; } },
      args: [url]
    });
    return (results && results[0] && results[0].result) || { text: "", url: "" };
  } catch (e) { return { text: "", url: "" }; }
}

// RPC：纯 service worker（与原项目一致，干净的 iPhone-UA 设备模拟，无页面指纹）
async function callRpcSW(rpcid, payload, sourcePath, tl, at) {
  const url = `https://accounts.google.com/devicephoneverification/_/DevicePhoneVerificationUi/data/batchexecute?rpcids=${rpcid}&source-path=${sourcePath}&hl=en&tl=${encodeURIComponent(tl)}&rt=c`;
  const body = new URLSearchParams({ "f.req": JSON.stringify([[[rpcid, JSON.stringify(payload), null, "generic"]]]), "at": at });
  const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, body: body.toString() });
  return await r.text();
}

async function handleDowngrade(qrUrl, tabId, pageUrl, fullUrl, pageTl, pageDsh, pageAt) {
  let targetUrl = (fullUrl && fullUrl.includes("devicephoneverification")) ? fullUrl : qrUrl;

  if (targetUrl.includes("g.co/")) {
    let r = await resolveShortUrlSW(targetUrl);
    if (!r && tabId) r = await resolveInMainWorld(tabId, qrUrl);
    if (!r) r = await resolveViaTab(qrUrl);
    if (r && r.includes("accounts.google.com")) targetUrl = r;
  }

  let at = pageAt || "", dsh = pageDsh || "", tl = pageTl || "";

  // TL/dsh 优先从 begin URL 查询参数提取（Google 已把 tl 挪到 URL，HTML 里的 ds:0/ADG- 已失效）
  try {
    const u = new URL(targetUrl);
    if (!tl) { const t = u.searchParams.get("tl"); if (t) tl = t; }
    if (!dsh) { const d = u.searchParams.get("dsh"); if (d) dsh = d; }
  } catch (e) {}

  // 拉取 begin 页（SW fetch 带 cookies）提取 at/dsh/tl
  let beginHtml = "";
  try {
    const initResp = await fetch(targetUrl, { credentials: "include" });
    beginHtml = await initResp.text();
    const ex = extractParams(beginHtml, targetUrl);
    if (!at && ex.at) at = ex.at;
    if (!dsh && ex.dsh) dsh = ex.dsh;
    if (!tl && ex.tl) tl = ex.tl;
  } catch (e) {}

  // 若 SW 未取全（cookie 不足时），用 MAIN world 补齐
  if ((!at || !dsh || !tl) && tabId) {
    const res = await fetchInMainWorld(tabId, targetUrl);
    if (res.text) {
      const ex = extractParams(res.text, res.url || targetUrl);
      if (!at && ex.at) at = ex.at;
      if (!dsh && ex.dsh) dsh = ex.dsh;
      if (!tl && ex.tl) tl = ex.tl;
    }
  }

  // 再不行，读当前页 HTML
  if ((!at || !dsh || !tl) && tabId) {
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: () => ({ html: document.documentElement.innerHTML, url: location.href }) });
      if (results && results[0] && results[0].result) {
        const ex = extractParams(results[0].result.html, results[0].result.url);
        if (!at && ex.at) at = ex.at;
        if (!dsh && ex.dsh) dsh = ex.dsh;
        if (!tl && ex.tl) tl = ex.tl;
      }
    } catch (e) {}
  }

  if (!at || !dsh || !tl) {
    const miss = [];
    if (!at) miss.push("SNlM0e");
    if (!dsh) miss.push("Qzxixc");
    if (!tl) miss.push("TL");
    throw new Error("未能提取: " + miss.join(" / "));
  }

  // ---- RPC + consent：纯 service worker 流程（原项目验证可用） ----
  const initiateResp = await callRpcSW("MypxBd", [tl, dsh, false, null, null, false, null, null, "browser"], "%2Fdevicephoneverification%2Finitiate", tl, at);

  const consentUrl = `https://accounts.google.com/devicephoneverification/consent?flow=browser&plt&dsh=${encodeURIComponent(dsh)}&hl=en&tl=${encodeURIComponent(tl)}`;
  const consentResp = await fetch(consentUrl, { credentials: "include" });
  const consentHtml = await consentResp.text();

  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  let rid = "";
  const cm = consentHtml.match(uuidRe);
  if (cm) rid = cm[0];
  if (!rid && initiateResp) { const im = initiateResp.match(uuidRe); if (im) rid = im[0]; }

  if (!rid) {
    // 诊断：把真实服务端响应片段带回，避免继续盲猜
    const clean = (s) => (s || "").replace(/\s+/g, " ").replace(/[^\x20-\x7e\u4e00-\u9fff]/g, "").slice(0, 140);
    throw new Error("未能从 consent 页提取 UUID ｜ MypxBd响应: [" + clean(initiateResp) + "] ｜ consent响应: [" + clean(consentHtml) + "]");
  }

  const ydResp = await callRpcSW("YDtwf", [null, rid, dsh, 7, null, tl, false], "%2Fdevicephoneverification%2Fmodacintro", tl, at);
  return { ok: true, rid, ydResp };
}