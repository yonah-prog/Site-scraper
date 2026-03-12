#!/usr/bin/env python3
"""
Website Content Scraper
-----------------------
Give it a URL, it crawls the full sitemap and extracts all text from every page.

Usage:
    python scraper.py https://example.com
    python scraper.py https://example.com --output ./my-output
"""

import argparse
import json
import os
import re
import sys
import time
from urllib.parse import urljoin, urlparse

import ssl
import warnings
import certifi
import requests
import urllib3
from bs4 import BeautifulSoup

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

# ── Config ──────────────────────────────────────────────────────────────────
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (compatible; SiteTextScraper/1.0; "
        "+https://github.com/your-org/website-scraper)"
    )
}
REQUEST_DELAY = 0.5   # seconds between requests (be polite)
REQUEST_TIMEOUT = 15  # seconds

# Tags whose content we skip entirely (navigation noise)
SKIP_TAGS = {"script", "style", "noscript", "header", "footer", "nav", "aside"}

# ── Helpers ──────────────────────────────────────────────────────────────────

def get(url: str) -> requests.Response | None:
    """GET a URL, return Response or None on failure."""
    try:
        resp = requests.get(
            url, headers=HEADERS, timeout=REQUEST_TIMEOUT,
            verify=certifi.where()
        )
        resp.raise_for_status()
        return resp
    except requests.exceptions.SSLError:
        # Fall back to no SSL verification if cert chain fails
        try:
            resp = requests.get(
                url, headers=HEADERS, timeout=REQUEST_TIMEOUT, verify=False
            )
            resp.raise_for_status()
            return resp
        except Exception as e:
            print(f"  [WARN] Could not fetch {url}: {e}")
            return None
    except Exception as e:
        print(f"  [WARN] Could not fetch {url}: {e}")
        return None


def normalize(url: str, base: str) -> str:
    """Make URL absolute and strip fragments/trailing slashes."""
    url = urljoin(base, url).split("#")[0].rstrip("/")
    return url


def same_domain(url: str, base_domain: str) -> bool:
    parsed = urlparse(url)
    return parsed.netloc == base_domain or parsed.netloc == ""


# ── Sitemap parsing ──────────────────────────────────────────────────────────

def urls_from_sitemap_xml(xml_text: str, base: str) -> list[str]:
    """Extract all <loc> URLs from a sitemap or sitemap index XML."""
    soup = BeautifulSoup(xml_text, "lxml-xml")
    return [normalize(tag.get_text(strip=True), base) for tag in soup.find_all("loc")]


def find_sitemap_urls(base_url: str) -> list[str]:
    """
    Try common sitemap locations, then fall back to robots.txt.
    Returns a flat list of page URLs.
    """
    origin = f"{urlparse(base_url).scheme}://{urlparse(base_url).netloc}"
    candidates = [
        urljoin(origin, "/sitemap.xml"),
        urljoin(origin, "/sitemap_index.xml"),
        urljoin(origin, "/sitemap-index.xml"),
        urljoin(origin, "/sitemap/sitemap.xml"),
    ]

    # Also check robots.txt for Sitemap: directives
    robots = get(urljoin(origin, "/robots.txt"))
    if robots:
        for line in robots.text.splitlines():
            if line.lower().startswith("sitemap:"):
                url = line.split(":", 1)[1].strip()
                if url not in candidates:
                    candidates.insert(0, url)

    all_page_urls: list[str] = []

    for sitemap_url in candidates:
        resp = get(sitemap_url)
        if not resp:
            continue
        ct = resp.headers.get("Content-Type", "")
        if "xml" not in ct and not resp.text.strip().startswith("<"):
            continue

        locs = urls_from_sitemap_xml(resp.text, origin)
        if not locs:
            continue

        print(f"  Found sitemap: {sitemap_url} ({len(locs)} entries)")

        # Detect sitemap index: entries that point to other sitemaps
        child_sitemaps = [u for u in locs if u.endswith(".xml")]
        page_urls = [u for u in locs if not u.endswith(".xml")]

        # Recurse into child sitemaps
        for child_url in child_sitemaps:
            child_resp = get(child_url)
            if child_resp:
                child_locs = urls_from_sitemap_xml(child_resp.text, origin)
                page_urls.extend([u for u in child_locs if not u.endswith(".xml")])

        all_page_urls.extend(page_urls)
        if all_page_urls:
            break  # Stop after first successful sitemap

    return list(dict.fromkeys(all_page_urls))  # deduplicate, preserve order


# ── Crawler fallback ─────────────────────────────────────────────────────────

def crawl(start_url: str, max_pages: int = 500) -> list[str]:
    """
    BFS crawl starting from start_url.
    Stays on the same domain, respects max_pages.
    """
    base_domain = urlparse(start_url).netloc
    visited: set[str] = set()
    queue: list[str] = [normalize(start_url, start_url)]
    found: list[str] = []

    while queue and len(found) < max_pages:
        url = queue.pop(0)
        if url in visited:
            continue
        visited.add(url)

        resp = get(url)
        if not resp:
            continue
        if "text/html" not in resp.headers.get("Content-Type", ""):
            continue

        found.append(url)
        soup = BeautifulSoup(resp.text, "lxml")

        for tag in soup.find_all("a", href=True):
            href = normalize(tag["href"], url)
            if href not in visited and same_domain(href, base_domain):
                queue.append(href)

        time.sleep(REQUEST_DELAY)

    return found


# ── Text extraction ───────────────────────────────────────────────────────────

def extract_text(html: str) -> str:
    """Return clean plain-text from an HTML page."""
    soup = BeautifulSoup(html, "lxml")

    # Remove noisy tags
    for tag in soup(SKIP_TAGS):
        tag.decompose()

    # Get text, collapse whitespace
    text = soup.get_text(separator="\n")
    lines = [line.strip() for line in text.splitlines()]
    lines = [l for l in lines if l]  # drop empty lines

    # Collapse runs of blank lines
    cleaned: list[str] = []
    prev_blank = False
    for line in lines:
        if not line:
            if not prev_blank:
                cleaned.append("")
            prev_blank = True
        else:
            cleaned.append(line)
            prev_blank = False

    return "\n".join(cleaned)


def safe_filename(url: str, index: int) -> str:
    """Turn a URL into a safe filename."""
    parsed = urlparse(url)
    path = (parsed.netloc + parsed.path).strip("/")
    path = re.sub(r"[^\w\-/]", "_", path)
    path = re.sub(r"_+", "_", path).strip("_")
    return f"{index:04d}_{path or 'index'}.txt"


# ── Main ─────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Scrape all text from a website.")
    parser.add_argument("url", help="The root URL of the website to scrape")
    parser.add_argument(
        "--output", "-o", default="./output",
        help="Directory to save extracted text files (default: ./output)"
    )
    parser.add_argument(
        "--delay", type=float, default=REQUEST_DELAY,
        help=f"Seconds between requests (default: {REQUEST_DELAY})"
    )
    parser.add_argument(
        "--max-pages", type=int, default=500,
        help="Max pages when falling back to crawl mode (default: 500)"
    )
    args = parser.parse_args()

    base_url = args.url.rstrip("/")
    if not base_url.startswith("http"):
        base_url = "https://" + base_url

    output_dir = args.output
    os.makedirs(output_dir, exist_ok=True)

    print(f"\n{'='*60}")
    print(f"  Website Scraper")
    print(f"  Target : {base_url}")
    print(f"  Output : {os.path.abspath(output_dir)}")
    print(f"{'='*60}\n")

    # Step 1: Discover URLs
    print("[ 1/3 ] Discovering pages via sitemap...")
    urls = find_sitemap_urls(base_url)

    if not urls:
        print("  No sitemap found — falling back to crawler...")
        urls = crawl(base_url, max_pages=args.max_pages)

    if not urls:
        # Last resort: just scrape the root URL
        print("  Crawl found nothing — scraping root URL only.")
        urls = [base_url]

    print(f"\n  {len(urls)} page(s) to scrape.\n")

    # Step 2: Scrape each page
    print("[ 2/3 ] Extracting text from each page...")
    results = []
    for i, url in enumerate(urls, 1):
        print(f"  [{i}/{len(urls)}] {url}")
        time.sleep(args.delay)

        resp = get(url)
        if not resp:
            continue

        text = extract_text(resp.text)
        filename = safe_filename(url, i)
        filepath = os.path.join(output_dir, filename)

        with open(filepath, "w", encoding="utf-8") as f:
            f.write(f"URL: {url}\n")
            f.write("=" * 60 + "\n\n")
            f.write(text)

        results.append({"url": url, "file": filename, "chars": len(text)})

    # Step 3: Write index
    print(f"\n[ 3/3 ] Writing index file...")
    index_path = os.path.join(output_dir, "_index.json")
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(
            {"site": base_url, "pages": len(results), "files": results},
            f, indent=2
        )

    print(f"\n{'='*60}")
    print(f"  Done! Scraped {len(results)} page(s).")
    print(f"  Files saved to: {os.path.abspath(output_dir)}")
    print(f"  Index: {os.path.abspath(index_path)}")
    print(f"{'='*60}\n")


if __name__ == "__main__":
    main()
