const STATIC_CACHE = "gatepass-static-v5";
const SCANNER_SHELL_CACHE = "gatepass-scanner-v5";

const PUBLIC_ASSETS = [
  "/manifest.json",
  "/logo.jpg",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline — GatePass AU</title><style>body{font-family:system-ui,sans-serif;background:#0B1120;color:#F8FAFC;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}.card{background:rgba(21,31,56,0.85);border:1px solid rgba(255,255,255,0.14);border-radius:16px;padding:24px;max-width:360px;box-shadow:0 14px 38px rgba(2,6,23,0.45)}h1{font-size:16px;margin:0 0 8px;color:#F8FAFC}p{font-size:13px;color:#CBD5E1;margin:0 0 16px}button{background:#7C3AED;color:#fff;border:0;border-radius:8px;padding:10px 16px;font-size:13px;font-weight:500;cursor:pointer}</style></head><body><div class="card"><h1>You are offline</h1><p>Reconnect to the internet to sign in or load this page.</p><button onclick="location.reload()">Retry</button></div></body></html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) =>
        Promise.all(
          PUBLIC_ASSETS.map((asset) =>
            cache.add(new Request(asset, { credentials: "omit" })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([STATIC_CACHE, SCANNER_SHELL_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => !keep.has(k)).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "PURGE_AUTH_CACHES") {
    event.waitUntil(caches.delete(SCANNER_SHELL_CACHE));
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API calls or Next.js RSC data fetches
  if (
    url.pathname.startsWith("/api/") ||
    url.searchParams.has("_rsc") ||
    url.pathname.startsWith("/_next/data/")
  ) {
    return;
  }

  // Immutable hashed JS/CSS bundles: cache-first
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok && !response.redirected) {
              const copy = response.clone();
              caches
                .open(STATIC_CACHE)
                .then((cache) => cache.put(request, copy))
                .catch(() => {});
            }
            return response;
          })
      )
    );
    return;
  }

  // Public brand icons & manifest: stale-while-revalidate
  if (PUBLIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response.ok && !response.redirected) {
              const copy = response.clone();
              caches
                .open(STATIC_CACHE)
                .then((cache) => cache.put(request, copy))
                .catch(() => {});
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
    return;
  }

  // Navigation documents only
  if (request.mode === "navigate" || request.destination === "document") {
    const isScanEligible = url.pathname === "/scan" || url.pathname === "/";
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (
            url.pathname === "/scan" &&
            response.ok &&
            !response.redirected &&
            response.type === "basic"
          ) {
            const copy = response.clone();
            caches
              .open(SCANNER_SHELL_CACHE)
              .then((cache) => cache.put("/scan", copy))
              .catch(() => {});
            return response;
          }
          if (response.status >= 500 && isScanEligible) {
            const cachedScan = await caches
              .open(SCANNER_SHELL_CACHE)
              .then((c) => c.match("/scan"));
            if (cachedScan) return cachedScan;
          }
          return response;
        })
        .catch(async () => {
          if (isScanEligible) {
            const cachedScan = await caches
              .open(SCANNER_SHELL_CACHE)
              .then((c) => c.match("/scan"));
            if (cachedScan) return cachedScan;
          }

          return new Response(OFFLINE_HTML, {
            status: 503,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        })
    );
  }
});
