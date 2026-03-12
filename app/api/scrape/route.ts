import { NextRequest, NextResponse } from "next/server";
import JSZip from "jszip";
import { scrapeWebsite } from "@/lib/scraper";

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  let url: string;

  try {
    const body = await request.json();
    url = body.url?.trim();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (!url) {
    return NextResponse.json({ error: "URL is required." }, { status: 400 });
  }

  // Normalise URL
  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    url = "https://" + url;
  }

  try {
    new URL(url);
  } catch {
    return NextResponse.json({ error: "Invalid URL." }, { status: 400 });
  }

  try {
    const pages = await scrapeWebsite(url, 100);

    if (!pages.length) {
      return NextResponse.json(
        { error: "No pages could be scraped from that URL." },
        { status: 422 }
      );
    }

    // Build ZIP
    const zip = new JSZip();

    for (const page of pages) {
      zip.file(page.filename, page.content);
    }

    // Add summary index
    const index = pages.map((p, i) => `${i + 1}. ${p.url}  →  ${p.filename}`).join("\n");
    zip.file("_index.txt", `Site: ${url}\nPages scraped: ${pages.length}\n\n${index}\n`);

    const zipBuffer = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });

    const domain = new URL(url).hostname.replace(/\./g, "-");
    const filename = `${domain}-scraped.zip`;
    const blob = new Blob([zipBuffer], { type: "application/zip" });

    return new Response(blob, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": zipBuffer.byteLength.toString(),
      },
    });
  } catch (err) {
    console.error("Scrape error:", err);
    return NextResponse.json(
      { error: "Something went wrong while scraping. Please try again." },
      { status: 500 }
    );
  }
}
