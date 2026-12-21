// 公网隧道（pinggy 等）与 Metro 之间的头归一化代理：
// 隧道可能注入多值的 X-Forwarded-Proto（"https, https"），Metro 的 new URL() 会抛 Invalid URL → 500。
// 这里只保留第一个值后再转发给 127.0.0.1:8082，支持 HTTP 与 WebSocket（Metro HMR）。
const http = require("http");
const net = require("net");

const PROXY_PORT = Number(process.env.METRO_PROXY_PORT || 8083);
const TARGET = {
  host: process.env.METRO_PROXY_TARGET_HOST || "127.0.0.1",
  port: Number(process.env.METRO_PROXY_TARGET_PORT || 8082),
};

function clean(headers) {
  const h = { ...headers };
  for (const k of ["x-forwarded-proto", "x-forwarded-host"]) {
    if (h[k]) h[k] = String(h[k]).split(",")[0].trim();
  }
  // 必须去掉 RFC 7239 的 Forwarded 头：pinggy 会注入 `Forwarded: for=…;host=…;proto=https`，
  // Expo 的 manifest 中间件看到它就把 launchAsset.url 输出成**相对路径**
  // （`apps/mobile-app/node_modules/…` 没有协议和域名），Expo Go 解析失败 → 「Something went wrong」。
  // 实测：带 Forwarded → 相对路径；不带（或只有 Host / X-Forwarded-*）→ 带隧道域名的绝对 URL。
  delete h.forwarded;
  return h;
}

const server = http.createServer((req, res) => {
  const headers = clean(req.headers);
  const upstream = http.request(
    { host: TARGET.host, port: TARGET.port, method: req.method, path: req.url, headers },
    (pres) => {
      res.writeHead(pres.statusCode || 502, pres.headers);
      pres.pipe(res);
    },
  );
  upstream.on("error", (e) => {
    if (!res.headersSent) res.writeHead(502);
    res.end("proxy error: " + e.message);
  });
  req.on("error", () => upstream.destroy());
  req.pipe(upstream);
});

server.on("upgrade", (req, socket, head) => {
  const headers = clean(req.headers);
  const upstream = net.connect(TARGET.port, TARGET.host, () => {
    const raw =
      `${req.method} ${req.url} HTTP/1.1\r\n` +
      Object.entries(headers)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`)
        .join("\r\n") +
      "\r\n\r\n";
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

server.listen(PROXY_PORT, "127.0.0.1", () =>
  console.log(`[metro-proxy] 127.0.0.1:${PROXY_PORT} -> ${TARGET.host}:${TARGET.port}`),
);
