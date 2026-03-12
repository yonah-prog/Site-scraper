import { NextRequest } from "next/server";
import { scrapeWebsite } from "@/lib/scraper";

export const maxDuration = 300;

type SseEvent =
  | { type: "status"; message: string }
  | { type: "total"; count: number }
  | { type: "progress"; current: number; total: number; url: string }
  | { type: "done"; filename: string; data: string }
  | { type: "error"; message: string };

export async function POST(request: NextRequest) {
  let url: string;

  try {
    const body = await request.json();
    url = body.url?.trim();
  } catch {
    return new Response("Invalid request body.", { status: 400 });
  }

  if (!url) return new Response("URL is required.", { status: 400 });

  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = "https://" + url;
  }

  try {
    new URL(url);
  } catch {
    return new Response("Invalid URL.", { status: 400 });
  }

  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  const send = async (event: SseEvent) => {
    await writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  };

  // Run scraping asynchronously so the SSE stream starts immediately
  (async () => {
    try {
      await send({ type: "status", message: "Discovering pages…" });

      const pages = await scrapeWebsite(url, async (current, total, pageUrl) => {
        if (current === 1) {
          await send({ type: "total", count: total });
        }
        await send({ type: "progress", current, total, url: pageUrl });
      });

      if (!pages.length) {
        await send({ type: "error", message: "No pages could be scraped from that URL." });
        return;
      }

      await send({ type: "status", message: "Combining content…" });

      const separator = "=".repeat(80);
      const sections = pages.map(
        (p) => `${separator}\nSOURCE: ${p.url}\n${separator}\n\n${p.content.split("\n").slice(2).join("\n").trim()}`
      );
      const header = `KNOWLEDGE BASE EXPORT\nSite: ${url}\nPages: ${pages.length}\nExported: ${new Date().toISOString()}\n\n`;
      const combined = header + sections.join("\n\n\n");

      const domain = new URL(url).hostname.replace(/\./g, "-");
      const filename = `${domain}-knowledge-base.txt`;
      const data = btoa(unescape(encodeURIComponent(combined)));

      await send({ type: "done", filename, data });
    } catch (err) {
      console.error("Scrape error:", err);
      await send({ type: "error", message: "Something went wrong while scraping. Please try again." });
    } finally {
      await writer.close();
    }
  })();

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
