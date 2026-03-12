"use client";

import { useState, useRef } from "react";

type Status = "idle" | "loading" | "done" | "error";

interface Progress {
  current: number;
  total: number;
  url: string;
  statusMsg: string;
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [filename, setFilename] = useState("");
  const [progress, setProgress] = useState<Progress>({ current: 0, total: 0, url: "", statusMsg: "" });
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;

    setStatus("loading");
    setErrorMsg("");
    setFilename("");
    setProgress({ current: 0, total: 0, url: "", statusMsg: "Connecting…" });

    try {
      const resp = await fetch("/api/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`Request failed (${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const event = JSON.parse(line.slice(6));

          if (event.type === "status") {
            setProgress((p) => ({ ...p, statusMsg: event.message }));
          } else if (event.type === "total") {
            setProgress((p) => ({ ...p, total: event.count, statusMsg: `Found ${event.count} page(s)…` }));
          } else if (event.type === "progress") {
            setProgress({ current: event.current, total: event.total, url: event.url, statusMsg: "" });
          } else if (event.type === "done") {
            const binary = atob(event.data);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            const blob = new Blob([bytes], { type: "application/zip" });
            const objUrl = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = objUrl;
            a.download = event.filename;
            a.click();
            URL.revokeObjectURL(objUrl);
            setFilename(event.filename);
            setStatus("done");
          } else if (event.type === "error") {
            throw new Error(event.message);
          }
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Unknown error.");
      setStatus("error");
    }
  }

  function reset() {
    setStatus("idle");
    setUrl("");
    setErrorMsg("");
    setFilename("");
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  return (
    <main className="min-h-screen bg-gray-950 text-white flex flex-col items-center justify-center px-4">
      <div className="mb-10 text-center">
        <h1 className="text-4xl font-bold tracking-tight mb-2">Site Scraper</h1>
        <p className="text-gray-400 text-sm">
          Enter a URL — we&apos;ll crawl the full site and download all text as a ZIP.
        </p>
      </div>

      <div className="w-full max-w-xl bg-gray-900 border border-gray-800 rounded-2xl p-8 shadow-xl">

        {(status === "idle" || status === "error") && (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <label className="text-sm text-gray-400 font-medium" htmlFor="url-input">
              Website URL
            </label>
            <input
              id="url-input"
              ref={inputRef}
              type="text"
              placeholder="https://example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-4 py-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              autoFocus
            />

            {status === "error" && (
              <p className="text-red-400 text-sm bg-red-950/40 border border-red-800 rounded-lg px-4 py-3">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={!url.trim()}
              className="mt-1 w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold py-3 rounded-lg transition-colors"
            >
              Scrape &amp; Download
            </button>
          </form>
        )}

        {status === "loading" && (
          <div className="flex flex-col items-center gap-5 py-6">
            <svg
              className="animate-spin h-10 w-10 text-blue-500"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
            >
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
            </svg>

            <div className="w-full text-center">
              {progress.total > 0 ? (
                <>
                  <p className="font-medium tabular-nums">
                    Scraping page {progress.current} of {progress.total}
                  </p>
                  {/* Progress bar */}
                  <div className="mt-3 w-full bg-gray-800 rounded-full h-1.5">
                    <div
                      className="bg-blue-500 h-1.5 rounded-full transition-all duration-200"
                      style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }}
                    />
                  </div>
                  <p className="mt-2 text-gray-500 text-xs truncate max-w-xs mx-auto" title={progress.url}>
                    {progress.url}
                  </p>
                </>
              ) : (
                <p className="font-medium text-gray-300">{progress.statusMsg || "Connecting…"}</p>
              )}
            </div>
          </div>
        )}

        {status === "done" && (
          <div className="flex flex-col items-center gap-5 py-4 text-center">
            <div className="flex items-center justify-center w-14 h-14 rounded-full bg-green-900/40 border border-green-700">
              <svg className="w-7 h-7 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <div>
              <p className="font-semibold text-lg">Download started!</p>
              <p className="text-gray-400 text-sm mt-1">
                Saved as <span className="text-gray-200 font-mono">{filename}</span>
              </p>
            </div>
            <button
              onClick={reset}
              className="mt-2 px-6 py-2 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-lg text-sm transition-colors"
            >
              Scrape another site
            </button>
          </div>
        )}
      </div>

      <p className="mt-6 text-xs text-gray-600 text-center max-w-sm">
        Respects sitemaps. Falls back to BFS crawling. No page limit.
      </p>
    </main>
  );
}
