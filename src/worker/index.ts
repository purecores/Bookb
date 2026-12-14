import type { BookmarkDataset } from "../shared/types";

export interface Env {
  ASSETS: Fetcher;
}

const VALID_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

let cachedDataset: BookmarkDataset | null = null;

function isSafePublicHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  if (!lower || lower.length > 253) return false;
  if (IPV4_RE.test(lower) || lower.includes(":")) return false;
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".lan") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".arpa")
  ) {
    return false;
  }
  return VALID_HOSTNAME_RE.test(lower);
}

async function loadDataset(request: Request, env: Env): Promise<BookmarkDataset> {
  if (cachedDataset) return cachedDataset;
  const assetUrl = new URL("/data/bookmarks.json", request.url);
  const res = await env.ASSETS.fetch(new Request(assetUrl.toString()));
  if (!res.ok) {
    throw new Error(`Failed to load bookmarks dataset: ${res.status}`);
  }
  cachedDataset = (await res.json()) as BookmarkDataset;
  return cachedDataset;
}

async function fetchUpstreamIcon(host: string): Promise<Response | null> {
  const encoded = encodeURIComponent(host);
  const sources = [
    `https://www.google.com/s2/favicons?domain=${encoded}&sz=64`,
    `https://icons.duckduckgo.com/ip3/${encoded}.ico`,
  ];

  for (const src of sources) {
    try {
      const res = await fetch(src, {
        signal: AbortSignal.timeout(3000),
        headers: {
          Accept: "image/avif,image/webp,image/png,image/x-icon,image/*;q=0.8",
        },
        cf: {
          cacheEverything: true,
          cacheTtl: 604800,
        },
      });

      if (!res.ok) continue;
      const contentType = res.headers.get("content-type") || "";
      if (!contentType.toLowerCase().startsWith("image/")) continue;

      const bytes = await res.arrayBuffer();
      if (bytes.byteLength === 0 || bytes.byteLength > 131072) continue;

      return new Response(bytes, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=604800, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      // Try next fallback source
    }
  }

  return null;
}

async function handleIconProxy(
  request: Request,
  url: URL,
  ctx: ExecutionContext
): Promise<Response> {
  const rawHost = url.searchParams.get("host") || "";
  const host = rawHost.trim().toLowerCase();

  if (!isSafePublicHost(host)) {
    return new Response(null, {
      status: 400,
      headers: { "Cache-Control": "public, max-age=3600" },
    });
  }

  const cache = (caches as unknown as { default: Cache }).default;
  const cacheKey = new Request(
    `https://bookb-icon-cache.internal/v1/${encodeURIComponent(host)}`,
    { method: "GET" }
  );

  const cached = await cache.match(cacheKey);
  if (cached) {
    return cached;
  }

  const iconResponse = await fetchUpstreamIcon(host);
  if (!iconResponse) {
    const miss = new Response(null, {
      status: 404,
      headers: { "Cache-Control": "public, max-age=3600" },
    });
    ctx.waitUntil(cache.put(cacheKey, miss.clone()));
    return miss;
  }

  ctx.waitUntil(cache.put(cacheKey, iconResponse.clone()));
  return iconResponse;
}

async function handleBookmarksApi(
  request: Request,
  url: URL,
  env: Env
): Promise<Response> {
  const dataset = await loadDataset(request, env);
  const query = (url.searchParams.get("q") || "").trim().toLowerCase();
  const folderId = (url.searchParams.get("folder") || "").trim();

  if (!query && !folderId) {
    return Response.json(dataset, {
      headers: {
        "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
      },
    });
  }

  const folderDescendants = new Set<string>();
  if (folderId) {
    const byId = new Map(dataset.folders.map((f) => [f.id, f]));
    const queue = [folderId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (folderDescendants.has(current)) continue;
      folderDescendants.add(current);
      const node = byId.get(current);
      if (node) {
        for (const childId of node.childrenIds) queue.push(childId);
      }
    }
  }

  const items = dataset.items.filter((item) => {
    if (folderId && !folderDescendants.has(item.folderId)) return false;
    if (!query) return true;
    const haystack = `${item.title} ${item.description ?? ""} ${item.host} ${item.url}`.toLowerCase();
    return haystack.includes(query);
  });

  return Response.json(
    {
      total: items.length,
      query: query || null,
      folderId: folderId || null,
      items,
    },
    {
      headers: {
        "Cache-Control": "public, max-age=120, stale-while-revalidate=3600",
      },
    }
  );
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/api/health") {
      try {
        const dataset = await loadDataset(request, env);
        const cfInfo = (request as Request & { cf?: { colo?: string } }).cf;
        return Response.json(
          {
            ok: true,
            service: "bookb",
            colo: cfInfo?.colo ?? "LOCAL",
            stats: dataset.stats,
            generatedAt: dataset.generatedAt,
          },
          {
            headers: {
              "Cache-Control": "no-cache",
            },
          }
        );
      } catch (err) {
        return Response.json(
          { ok: false, error: err instanceof Error ? err.message : "Unknown error" },
          { status: 500 }
        );
      }
    }

    if (request.method === "GET" && url.pathname === "/api/icon") {
      return handleIconProxy(request, url, ctx);
    }

    if (request.method === "GET" && url.pathname === "/api/bookmarks") {
      return handleBookmarksApi(request, url, env);
    }

    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
