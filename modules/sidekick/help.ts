// Server-only: reads content/sidekick-help from disk. next.config.ts traces that folder into the
// standalone build (outputFileTracingIncludes), so process.cwd() resolves it in production too.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type HelpPage = { slug: string; title: string; body: string };
export type HelpHit = { slug: string; title: string; excerpt: string };

const HELP_DIR = path.join(process.cwd(), "content", "sidekick-help");
const HEADING_WEIGHT = 3;
const EXCERPT_CHARS = 280;

let cached: Promise<HelpPage[]> | null = null;

async function readPages(): Promise<HelpPage[]> {
  const files = (await readdir(HELP_DIR)).filter((name) => name.endsWith(".md")).sort();
  return Promise.all(
    files.map(async (name) => {
      const body = (await readFile(path.join(HELP_DIR, name), "utf8")).replace(/\r\n/g, "\n").trim();
      const slug = name.slice(0, -".md".length);
      const title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() || slug;
      return { slug, title, body };
    })
  );
}

/** Every help page, read once per process. A failed read is not cached, so the next call retries. */
export function loadHelp(): Promise<HelpPage[]> {
  if (!cached) {
    cached = readPages().catch((error) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}

/** All pages as one block for the system prompt. */
export async function helpForPrompt(): Promise<string> {
  const pages = await loadHelp();
  return pages.map((page) => `<help_page slug="${page.slug}">\n${page.body}\n</help_page>`).join("\n\n");
}

function terms(query: string) {
  return Array.from(new Set(query.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []));
}

function count(haystack: string, term: string) {
  let hits = 0;
  for (let at = haystack.indexOf(term); at !== -1; at = haystack.indexOf(term, at + term.length)) hits += 1;
  return hits;
}

function excerptFor(body: string, words: string[]) {
  const blocks = body.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  const match =
    blocks.find((block) => !block.startsWith("#") && words.some((word) => block.toLowerCase().includes(word))) ??
    blocks.find((block) => words.some((word) => block.toLowerCase().includes(word))) ??
    blocks[0] ??
    "";
  const flat = match.replace(/\s+/g, " ");
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS - 1).trimEnd()}…` : flat;
}

/** Keyword score over headings (weighted) and body; best three pages with a hit. */
export async function searchHelp(query: string): Promise<HelpHit[]> {
  const words = terms(query);
  if (!words.length) return [];
  const pages = await loadHelp();
  return pages
    .map((page) => {
      const lower = page.body.toLowerCase();
      const headings = (page.body.match(/^#{1,6}\s+.+$/gm) ?? []).join("\n").toLowerCase();
      const score = words.reduce(
        (sum, word) => sum + count(lower, word) + HEADING_WEIGHT * count(headings, word),
        0
      );
      return { page, score };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.page.slug.localeCompare(b.page.slug))
    .slice(0, 3)
    .map(({ page }) => ({ slug: page.slug, title: page.title, excerpt: excerptFor(page.body, words) }));
}
