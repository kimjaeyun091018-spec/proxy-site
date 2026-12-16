// 간단한 웹 프록시 서버 (외부 패키지 없이 Node.js 18+ 내장 기능만 사용)
//
// 주소 형식:  /proxy/https://example.com/path?query
// 페이지 안의 링크, 이미지, 스크립트, CSS 주소를 모두 /proxy/... 형태로 바꿔서
// 사용자가 사이트를 돌아다녀도 계속 프록시를 거치게 한다.

import http from "node:http";
import { readFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = process.env.PORT || 3000;
const PREFIX = "/proxy/";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = path.join(__dirname, "public", "index.html");
const CLIENT_JS = path.join(__dirname, "public", "client.js");

// 브라우저로 그대로 넘기면 안 되는 응답 헤더
const DROP_RESPONSE_HEADERS = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "strict-transport-security",
  "content-encoding", // fetch가 이미 압축을 풀었음
  "content-length", // 내용을 고치므로 길이가 달라짐
  "transfer-encoding",
  "connection",
  "set-cookie", // 따로 고쳐서 넘긴다 (rewriteSetCookie)
  "alt-svc",
]);

// 원본 사이트로 넘길 요청 헤더
const PASS_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "cache-control",
  "content-type",
  "pragma",
  "range",
  "user-agent",
  "x-requested-with",
];

// ───────── 보안: 내부망 주소 차단 (SSRF 방지) ─────────
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateIp(v6.slice(7));
  return (
    v6 === "::" || v6 === "::1" ||
    v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80")
  );
}

async function assertPublicHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new Error("내부 주소에는 접속할 수 없습니다.");
  }
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error("내부 주소에는 접속할 수 없습니다.");
  }
}

// ───────── 쿠키 ─────────
// 원래 사이트의 쿠키를 브라우저에 저장하되, Path를 "/proxy/https://사이트/" 로 바꿔서
// 사이트마다 쿠키가 섞이지 않게 한다. 쿠키는 서버가 아니라 사용자 브라우저에만 저장된다.
const HOST_PREFIX = "__Host-";
const HOST_ALIAS = "__ph_host-"; // __Host- 쿠키는 Path=/ 만 허용되므로 이름을 바꿔 저장

function rewriteSetCookie(cookie, target, secureClient) {
  const parts = cookie.split(";").map((p) => p.trim()).filter(Boolean);
  let [nameValue, ...attrs] = parts;
  if (nameValue.startsWith(HOST_PREFIX)) nameValue = HOST_ALIAS + nameValue.slice(HOST_PREFIX.length);
  let cookiePath = "/";
  const out = [nameValue];
  for (const a of attrs) {
    const [k, ...v] = a.split("=");
    const key = k.trim().toLowerCase();
    const val = v.join("=").trim();
    if (key === "domain") continue;
    if (key === "path") { cookiePath = val.startsWith("/") ? val : "/"; continue; }
    if (key === "secure" && !secureClient) continue;
    if (key === "samesite" && val.toLowerCase() === "none" && !secureClient) continue;
    if (key === "partitioned" && !secureClient) continue;
    out.push(a);
  }
  out.push("Path=" + PREFIX + target.origin + cookiePath);
  return out.join("; ");
}

function restoreCookieHeader(header) {
  if (!header) return null;
  return header
    .split(";")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => (c.startsWith(HOST_ALIAS) ? HOST_PREFIX + c.slice(HOST_ALIAS.length) : c))
    .join("; ");
}

// 브라우저가 보낸 Referer(프록시 주소)를 원래 사이트 주소로 되돌림
function realReferer(req, fallback) {
  try {
    const r = new URL(req.headers.referer);
    const p = r.pathname + r.search;
    if (p.startsWith(PREFIX)) return new URL(fixScheme(p.slice(PREFIX.length))).href;
  } catch {}
  return fallback;
}

function fixScheme(s) {
  // 일부 환경은 "https://" 를 "https:/" 로 합쳐 버림
  return s.replace(/^(https?):\/(?!\/)/i, "$1://");
}

// ───────── 주소 변환 ─────────
function toProxy(raw, base) {
  if (!raw) return raw;
  const s = raw.trim();
  if (/^(data:|blob:|javascript:|mailto:|tel:|about:|#)/i.test(s)) return raw;
  try {
    const abs = new URL(s, base);
    if (abs.protocol !== "http:" && abs.protocol !== "https:") return raw;
    return PREFIX + abs.href;
  } catch {
    return raw;
  }
}

function rewriteCss(css, base) {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, u) => `url(${q}${toProxy(u, base)}${q})`)
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, u) => `@import ${q}${toProxy(u, base)}${q}`);
}

function rewriteHtml(html, base) {
  // href, src, action, poster, data-src 등
  html = html.replace(
    /(\s(?:href|src|action|poster|data-src|formaction)\s*=\s*)(["'])(.*?)\2/gi,
    (m, attr, q, u) => `${attr}${q}${toProxy(decodeEntities(u), base)}${q}`
  );
  // 따옴표 없는 속성: src=/a.js
  html = html.replace(
    /(\s(?:href|src|action|poster|data-src|formaction)\s*=\s*)([^\s"'>]+)/gi,
    (m, attr, u) => `${attr}"${toProxy(decodeEntities(u), base)}"`
  );
  // srcset="a.jpg 1x, b.jpg 2x"
  html = html.replace(/(\ssrcset\s*=\s*)(["'])(.*?)\2/gi, (m, attr, q, list) => {
    const out = list
      .split(",")
      .map((part) => {
        const [u, ...rest] = part.trim().split(/\s+/);
        return [toProxy(u, base), ...rest].join(" ");
      })
      .join(", ");
    return `${attr}${q}${out}${q}`;
  });
  // <style> 블록과 style="..." 속성 안의 url()
  html = html.replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, a, css, c) => a + rewriteCss(css, base) + c);
  html = html.replace(/(\sstyle\s*=\s*)(["'])(.*?)\2/gi, (m, attr, q, css) => attr + q + rewriteCss(css, base) + q);
  // 원본의 <base>, integrity(내용을 고치면 해시가 안 맞음) 제거
  html = html.replace(/<base\s[^>]*>/gi, "");
  html = html.replace(/\sintegrity\s*=\s*(["']).*?\1/gi, "");
  // 페이지 맨 앞에 클라이언트 스크립트 넣기 (JS 요청도 프록시로)
  const client = `<script src="/__proxy/client.js"></script>`;
  if (/<head[^>]*>/i.test(html)) html = html.replace(/(<head[^>]*>)/i, `$1${client}`);
  else html = client + html;
  // 화면 위쪽에 주소창 넣기
  const bar = `<div id="__proxy_bar" style="all:initial;position:fixed;z-index:2147483647;top:0;left:0;right:0;display:flex;gap:6px;padding:6px;background:#1f2937;font:14px sans-serif">
<a href="/" style="color:#fff;text-decoration:none;padding:4px 8px">🏠</a>
<form action="/go" method="get" style="all:initial;flex:1;display:flex;gap:6px">
<input name="url" value="${escapeAttr(readableUrl(base))}" onfocus="this.select()" style="flex:1;min-width:0;padding:4px 8px;border-radius:4px;border:0;font:14px sans-serif">
<button style="padding:4px 12px;border:0;border-radius:4px;background:#3b82f6;color:#fff;font:14px sans-serif;cursor:pointer">이동</button>
</form></div><div style="height:40px"></div>`;
  if (/<body[^>]*>/i.test(html)) html = html.replace(/(<body[^>]*>)/i, `$1${bar}`);
  else html = bar + html;
  return html;
}

function readableUrl(u) {
  try { return decodeURI(u); } catch { return u; }
}
function decodeEntities(s) {
  return s.replace(/&amp;/g, "&");
}
function escapeAttr(s) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

// 사용자가 입력한 값을 URL로 만든다 ("google.com" → "https://google.com")
function normalizeInput(input) {
  let s = (input || "").trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) {
    if (/\s/.test(s) || !s.includes(".")) {
      return "https://duckduckgo.com/html/?q=" + encodeURIComponent(s); // 검색어로 처리
    }
    s = "https://" + s;
  }
  try {
    return new URL(s).href;
  } catch {
    return null;
  }
}

// ───────── 요청 처리 ─────────
function sendError(res, status, message) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!DOCTYPE html><meta charset="utf-8"><title>오류</title>
<body style="font-family:sans-serif;padding:40px;text-align:center">
<h2>${status} 오류</h2><p>${escapeAttr(message)}</p><p><a href="/">처음으로</a></p></body>`);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

async function handleProxy(req, res, target) {
  let url;
  try {
    url = new URL(target);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
  } catch {
    return sendError(res, 400, "올바른 주소가 아닙니다.");
  }

  try {
    await assertPublicHost(url.hostname);
  } catch (e) {
    return sendError(res, 403, e.message);
  }

  const headers = {};
  for (const h of PASS_REQUEST_HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
  headers["referer"] = realReferer(req, url.origin + "/");
  if (req.headers.origin) headers["origin"] = new URL(headers["referer"]).origin;
  const cookie = restoreCookieHeader(req.headers.cookie);
  if (cookie) headers["cookie"] = cookie;
  const secureClient =
    req.headers["x-forwarded-proto"] === "https" || req.socket.encrypted === true;

  const init = { method: req.method, headers, redirect: "manual" };
  if (!["GET", "HEAD"].includes(req.method)) init.body = await readBody(req);

  let upstream;
  try {
    upstream = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    return sendError(res, 502, "사이트에 연결하지 못했습니다: " + (e.cause?.code || e.message));
  }

  const outHeaders = {};
  upstream.headers.forEach((v, k) => {
    if (!DROP_RESPONSE_HEADERS.has(k)) outHeaders[k] = v;
  });
  const setCookies = upstream.headers.getSetCookie();
  if (setCookies.length) {
    outHeaders["set-cookie"] = setCookies.map((c) => rewriteSetCookie(c, url, secureClient));
  }

  // 리다이렉트 → 프록시 주소로 바꿔서 전달
  if (upstream.status >= 300 && upstream.status < 400 && upstream.headers.get("location")) {
    outHeaders["location"] = toProxy(upstream.headers.get("location"), url.href);
    res.writeHead(upstream.status, outHeaders);
    return res.end();
  }

  const type = upstream.headers.get("content-type") || "";
  if (type.includes("text/html")) {
    const html = rewriteHtml(await upstream.text(), url.href);
    res.writeHead(upstream.status, { ...outHeaders, "content-type": "text/html; charset=utf-8" });
    return res.end(html);
  }
  if (type.includes("text/css")) {
    const css = rewriteCss(await upstream.text(), url.href);
    res.writeHead(upstream.status, { ...outHeaders, "content-type": "text/css; charset=utf-8" });
    return res.end(css);
  }

  // 이미지, 스크립트, 동영상 등은 그대로 흘려보냄
  res.writeHead(upstream.status, outHeaders);
  if (!upstream.body || req.method === "HEAD") return res.end();
  for await (const chunk of upstream.body) res.write(chunk);
  res.end();
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url, "http://local");

    if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(await readFile(INDEX_HTML));
    }

    if (reqUrl.pathname === "/__proxy/client.js") {
      res.writeHead(200, {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "public, max-age=300",
      });
      return res.end(await readFile(CLIENT_JS));
    }

    if (reqUrl.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end("ok");
    }

    // 첫 화면의 입력창 → /proxy/... 로 이동
    if (reqUrl.pathname === "/go") {
      const target = normalizeInput(reqUrl.searchParams.get("url"));
      if (!target) return sendError(res, 400, "주소를 입력해 주세요.");
      res.writeHead(302, { location: PREFIX + target });
      return res.end();
    }

    if (req.url.startsWith(PREFIX)) {
      // req.url을 그대로 써야 쿼리스트링이 보존된다
      return await handleProxy(req, res, fixScheme(req.url.slice(PREFIX.length)));
    }

    // 스크립트가 "/api/..." 같은 루트 경로로 요청한 경우:
    // Referer에 들어 있는 원래 사이트 주소를 보고 그 사이트로 보내준다.
    const ref = req.headers.referer;
    if (ref) {
      const refPath = new URL(ref).pathname + new URL(ref).search;
      if (refPath.startsWith(PREFIX)) {
        const origin = new URL(fixScheme(refPath.slice(PREFIX.length))).origin;
        res.writeHead(307, { location: PREFIX + origin + req.url });
        return res.end();
      }
    }

    sendError(res, 404, "페이지를 찾을 수 없습니다.");
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendError(res, 500, "서버 오류가 발생했습니다.");
    else res.end();
  }
});

server.listen(PORT, () => {
  console.log(`프록시 서버 실행 중: http://localhost:${PORT}`);
});
