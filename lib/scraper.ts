import * as cheerio from "cheerio";
import { XMLParser } from "fast-xml-parser";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (compatible; SiteTextScraper/1.0; +https://github.com/yonah-prog/Site-scraper)",
};
const TIMEOUT_MS = 15_000;
const SKIP_TAGS = ["script", "style", "noscript", "header", "footer", "nav", "aside"];

// ── HTTP ─────────────────────────────────────────────────────────────────────

async function fetchPage(url: string): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const resp = await fetch(url, { headers: HEADERS, signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  }
}

// ── URL helpers ───────────────────────────────────────────────────────────────

function normalize(url: string, base: string): string {
  try {
    const resolved = new URL(url, base);
    resolved.hash = "";
    let href = resolved.href;
    if (href.endsWith("/")) href = href.slice(0, -1);
    return href;
  } catch {
    return "";
  }
}

function sameDomain(url: string, baseDomain: string): boolean {
  try {
    return new URL(url).hostname === baseDomain;
  } catch {
    return false;
  }
}

// ── Sitemap discovery ─────────────────────────────────────────────────────────

const parser = new XMLParser({ ignoreAttributes: false });

function extractLocs(xml: string): string[] {
  try {
    const parsed = parser.parse(xml);
    const locs: string[] = [];
    const collect = (obj: unknown) => {
      if (!obj || typeof obj !== "object") return;
      const o = obj as Record<string, unknown>;
      if (typeof o.loc === "string") locs.push(o.loc);
      if (Array.isArray(o.loc)) locs.push(...(o.loc as string[]));
      for (const v of Object.values(o)) {
        if (Array.isArray(v)) v.forEach(collect);
        else if (typeof v === "object") collect(v);
      }
    };
    collect(parsed);
    return locs;
  } catch {
    return [];
  }
}

export async function findSitemapUrls(baseUrl: string): Promise<string[]> {
  const origin = new URL(baseUrl).origin;
  const candidates: string[] = [];

  // Check robots.txt first for Sitemap: directives
  const robots = await fetchPage(`${origin}/robots.txt`);
  if (robots) {
    for (const line of robots.split("\n")) {
      if (line.toLowerCase().startsWith("sitemap:")) {
        const u = line.split(":").slice(1).join(":").trim();
        if (u) candidates.push(u);
      }
    }
  }

  candidates.push(
    `${origin}/sitemap.xml`,
    `${origin}/sitemap_index.xml`,
    `${origin}/sitemap-index.xml`,
    `${origin}/sitemap/sitemap.xml`
  );

  const pageUrls: string[] = [];

  for (const sitemapUrl of candidates) {
    const text = await fetchPage(sitemapUrl);
    if (!text || !text.trim().startsWith("<")) continue;

    const locs = extractLocs(text);
    if (!locs.length) continue;

    const childSitemaps = locs.filter((u) => u.endsWith(".xml"));
    const pages = locs.filter((u) => !u.endsWith(".xml"));

    // Recurse into child sitemaps
    for (const child of childSitemaps) {
      const childText = await fetchPage(child);
      if (childText) {
        const childLocs = extractLocs(childText).filter((u) => !u.endsWith(".xml"));
        pages.push(...childLocs);
      }
    }

    pageUrls.push(...pages.map((u) => normalize(u, origin)));
    if (pageUrls.length) break;
  }

  // Deduplicate
  return [...new Set(pageUrls.filter(Boolean))];
}

// ── BFS crawler fallback ──────────────────────────────────────────────────────

export async function crawlFallback(startUrl: string, maxPages = 100): Promise<string[]> {
  const baseDomain = new URL(startUrl).hostname;
  const visited = new Set<string>();
  const queue: string[] = [normalize(startUrl, startUrl)];
  const found: string[] = [];

  while (queue.length && found.length < maxPages) {
    const url = queue.shift()!;
    if (!url || visited.has(url)) continue;
    visited.add(url);

    const html = await fetchPage(url);
    if (!html) continue;

    found.push(url);
    const $ = cheerio.load(html);

    $("a[href]").each((_, el) => {
      const href = normalize($(el).attr("href") ?? "", url);
      if (href && !visited.has(href) && sameDomain(href, baseDomain)) {
        queue.push(href);
      }
    });

    await new Promise((r) => setTimeout(r, 300));
  }

  return found;
}

// ── Text extraction ───────────────────────────────────────────────────────────

export function extractText(html: string): string {
  const $ = cheerio.load(html);
  SKIP_TAGS.forEach((tag) => $(tag).remove());

  const text = $.root().text();
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  return lines.join("\n");
}

// ── Filename helper ───────────────────────────────────────────────────────────

export function safeName(url: string, index: number): string {
  const parsed = new URL(url);
  const raw = (parsed.hostname + parsed.pathname).replace(/\/$/, "");
  const name = raw.replace(/[^\w\-/]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  return `${String(index).padStart(4, "0")}_${name || "index"}.txt`;
}

// ── Main orchestration (called by API route) ──────────────────────────────────

export type ProgressCallback = (current: number, total: number, url: string) => void;

export async function scrapeWebsite(
  baseUrl: string,
  onProgress?: ProgressCallback
): Promise<Array<{ filename: string; content: string; url: string }>> {
  let urls = await findSitemapUrls(baseUrl);

  if (!urls.length) {
    urls = await crawlFallback(baseUrl);
  }

  if (!urls.length) {
    urls = [baseUrl];
  }

  const results: Array<{ filename: string; content: string; url: string }> = [];

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    onProgress?.(i + 1, urls.length, url);

    const html = await fetchPage(url);
    if (!html) continue;

    const text = extractText(html);
    const filename = safeName(url, i + 1);
    const content = `URL: ${url}\n${"=".repeat(60)}\n\n${text}`;
    results.push({ filename, content, url });

    await new Promise((r) => setTimeout(r, 200));
  }

  return results;
}
