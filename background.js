/**
 * Google QR SMS Auto - Background Service Worker v2.5.1
 * Based on: https://github.com/havenicec/google-qr-sms-helper (MIT, havenicec)
 * v2.5:   回归原项目纯 service-worker 的 RPC/consent 流程（移除 MAIN world 指纹不一致问题）。
 * v2.5.1: 新增本地诊断日志收集（脱敏），方便用户一键复制反馈。日志仅存本地，绝不自动上传。
 */
const IPAD_MINI_UA = "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const CONSOLE_AUTO_URL = "https://console.cloud.google.com/?cloudshell=true&auto_qr_sms=1";

// ---- 诊断日志（本地环形缓冲，最多 60 条）----
const DIAG = [];
function dlog(s) {
  const line = "[" + new Date().toISOString().slice(11, 19) + "][bg] " + s;
  DIAG.push(line);
  while (DIAG.length > 60) DIAG.shift();
}
// 脱敏：抹掉长 token / 邮箱，避免日志里带出会话密钥或账号
function scrub(s) {
  return (s || "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<EMAIL>")
    .replace(/[A-Za-z0-9_\-]{40,}/g, "<TOKEN>")
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7e一-鿿]/g, "")
    .slice(0, 160);
}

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
  if (msg.action === "getLogs") { sendResponse({ logs: DIAG.join("\n") }); return true; }
  if (msg.action === "clearLogs") { DIAG.length = 0; sendResponse({ ok: true }); return true; }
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

async function callRpcSW(rpcid, payload, sourcePath, tl, at) {
  const url = `https://accounts.google.com/devicephoneverification/_/DevicePhoneVerificationUi/data/batchexecute?rpcids=${rpcid}&source-path=${sourcePath}&hl=en&tl=${encodeURIComponent(tl)}&rt=c`;
  const body = new URLSearchParams({ "f.req": JSON.stringify([[[rpcid, JSON.stringify(payload), null, "generic"]]]), "at": at });
  const r = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" }, body: body.toString() });
  const text = await r.text();
  dlog(rpcid + " HTTP=" + r.status + " len=" + text.length + " 片段=[" + scrub(text) + "]");
  return text;
}

async function handleDowngrade(qrUrl, tabId, pageUrl, fullUrl, pageTl, pageDsh, pageAt) {
  dlog("=== 开始降级 === QR类型=" + (qrUrl.includes("g.co") ? "g.co短链" : "直链") + " 页面=" + (pageUrl ? (() => { try { return new URL(pageUrl).pathname; } catch (e) { return "?"; } })() : "?"));
  let targetUrl = (fullUrl && fullUrl.includes("devicephoneverification")) ? fullUrl : qrUrl;

  if (targetUrl.includes("g.co/")) {
    let r = await resolveShortUrlSW(targetUrl);
    dlog("g.co解析[SW]=" + (r ? "成功" : "失败"));
    if (!r && tabId) { r = await resolveInMainWorld(tabId, qrUrl); dlog("g.co解析[MAIN]=" + (r ? "成功" : "失败")); }
    if (!r) { r = await resolveViaTab(qrUrl); dlog("g.co解析[Tab]=" + (r ? "成功" : "失败")); }
    if (r && r.includes("accounts.google.com")) targetUrl = r;
  }
  dlog("目标URL路径=" + (() => { try { return new URL(targetUrl).pathname; } catch (e) { return "无效"; } })() + " 含tl参数=" + /[?&]tl=/.test(targetUrl));

  let at = pageAt || "", dsh = pageDsh || "", tl = pageTl || "";
  try {
    const u = new URL(targetUrl);
    if (!tl) { const t = u.searchParams.get("tl"); if (t) tl = t; }
    if (!dsh) { const d = u.searchParams.get("dsh"); if (d) dsh = d; }
  } catch (e) {}

  try {
    const initResp = await fetch(targetUrl, { credentials: "include" });
    const beginHtml = await initResp.text();
    dlog("begin页[SW] HTTP=" + initResp.status + " len=" + beginHtml.length);
    const ex = extractParams(beginHtml, targetUrl);
    if (!at && ex.at) at = ex.at;
    if (!dsh && ex.dsh) dsh = ex.dsh;
    if (!tl && ex.tl) tl = ex.tl;
  } catch (e) { dlog("begin页[SW]异常=" + scrub(String(e))); }

  if ((!at || !dsh || !tl) && tabId) {
    const res = await fetchInMainWorld(tabId, targetUrl);
    dlog("begin页[MAIN] len=" + res.text.length);
    if (res.text) {
      const ex = extractParams(res.text, res.url || targetUrl);
      if (!at && ex.at) at = ex.at;
      if (!dsh && ex.dsh) dsh = ex.dsh;
      if (!tl && ex.tl) tl = ex.tl;
    }
  }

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

  dlog("参数提取: SNlM0e=" + (at ? "OK(len" + at.length + ")" : "缺失") + " Qzxixc=" + (dsh ? "OK(len" + dsh.length + ")" : "缺失") + " TL=" + (tl ? "OK(len" + tl.length + ")" : "缺失"));

  if (!at || !dsh || !tl) {
    const miss = [];
    if (!at) miss.push("SNlM0e");
    if (!dsh) miss.push("Qzxixc");
    if (!tl) miss.push("TL");
    dlog("ERROR 参数不全: " + miss.join(" / "));
    throw new Error("未能提取: " + miss.join(" / ") + "（点面板「复制诊断日志」反馈）");
  }

  const initiateResp = await callRpcSW("MypxBd", [tl, dsh, false, null, null, false, null, null, "browser"], "%2Fdevicephoneverification%2Finitiate", tl, at);

  const consentUrl = `https://accounts.google.com/devicephoneverification/consent?flow=browser&plt&dsh=${encodeURIComponent(dsh)}&hl=en&tl=${encodeURIComponent(tl)}`;
  const consentResp = await fetch(consentUrl, { credentials: "include" });
  const consentHtml = await consentResp.text();
  dlog("consent页 HTTP=" + consentResp.status + " len=" + consentHtml.length + " 片段=[" + scrub(consentHtml) + "]");

  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  let rid = "";
  const cm = consentHtml.match(uuidRe);
  if (cm) rid = cm[0];
  if (!rid && initiateResp) { const im = initiateResp.match(uuidRe); if (im) rid = im[0]; }
  dlog("consent UUID=" + (rid ? "找到" : "未找到"));

  if (!rid) {
    throw new Error("未能从 consent 页提取 UUID（点面板「复制诊断日志」反馈）");
  }

  const ydResp = await callRpcSW("YDtwf", [null, rid, dsh, 7, null, tl, false], "%2Fdevicephoneverification%2Fmodacintro", tl, at);
  const ok = ydResp.includes("[3,null,4]");
  dlog("YDtwf 含[3,null,4]=" + ok + " => " + (ok ? "降级成功" : "服务端未确认"));
  return { ok: true, rid, ydResp };
}
