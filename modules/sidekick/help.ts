// Server-only: reads content/sidekick-help from disk. next.config.ts traces that folder into the
// standalone build (outputFileTracingIncludes), so process.cwd() resolves it in production too.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type HelpPage = { slug: string; title: string; covers: string; body: string };

/** Pages always sent whole in the system prompt; every other page is listed by title and opened with read_help_page. */
export const CORE_HELP_SLUGS = ["getting-started", "india-post-booking", "order-errors", "wallet-and-plan"] as const;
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
      const covers = /^>\s*Covers:\s*(.+)$/m.exec(body)?.[1]?.trim() ?? "";
      return { slug, title, covers, body };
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

const isCore = (slug: string) => (CORE_HELP_SLUGS as readonly string[]).includes(slug);

/** Core pages whole, then an index of the other pages (slug, title, what they cover) for read_help_page. */
export async function helpForPrompt(): Promise<string> {
  const pages = await loadHelp();
  const core = pages
    .filter((page) => isCore(page.slug))
    .map((page) => `<help_page slug="${page.slug}">\n${page.body}\n</help_page>`);
  const others = pages
    .filter((page) => !isCore(page.slug))
    .map((page) => `- ${page.slug}: ${page.title}${page.covers ? ` — ${page.covers}` : ""}`);
  if (!others.length) return core.join("\n\n");
  return [
    ...core,
    "More help pages (call read_help_page with the slug to read one before answering about its topic):",
    others.join("\n"),
  ].join("\n\n");
}

/** One help page by slug, or null. */
export async function getHelpPage(slug: string): Promise<HelpPage | null> {
  return (await loadHelp()).find((page) => page.slug === slug) ?? null;
}

const MIN_TERM_LENGTH = 3;
const STOP_WORDS = new Set([
  "the", "and", "for", "are", "was", "were", "but", "not", "you", "your", "yours", "our", "its", "his", "her",
  "they", "them", "their", "this", "that", "these", "those", "there", "here", "with", "from", "into", "onto",
  "about", "what", "when", "where", "which", "who", "whom", "why", "how", "does", "did", "doing", "done", "can",
  "could", "should", "would", "will", "shall", "may", "might", "must", "have", "has", "had", "get", "got",
  "any", "all", "some", "out", "off", "too", "very", "just", "also", "than", "then", "mean", "means", "meaning",
  "please", "help", "tell", "want", "need", "use", "using", "one",
]);

/** Lowercase words; underscores stay inside a word so codes like INVALID_BARCODE remain whole. */
function tokenize(text: string) {
  return text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
}

function terms(query: string) {
  return Array.from(
    new Set(tokenize(query).filter((word) => word.length >= MIN_TERM_LENGTH && !STOP_WORDS.has(word)))
  );
}

function frequencies(text: string) {
  const counts = new Map<string, number>();
  for (const word of tokenize(text)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

function excerptFor(body: string, words: string[]) {
  const blocks = body.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  const hasTerm = (block: string) => {
    const present = new Set(tokenize(block));
    return words.some((word) => present.has(word));
  };
  const match =
    blocks.find((block) => !block.startsWith("#") && hasTerm(block)) ??
    blocks.find(hasTerm) ??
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
      const body = frequencies(page.body);
      const headings = frequencies((page.body.match(/^#{1,6}\s+.+$/gm) ?? []).join("\n"));
      const score = words.reduce(
        (sum, word) => sum + (body.get(word) ?? 0) + HEADING_WEIGHT * (headings.get(word) ?? 0),
        0
      );
      return { page, score };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.page.slug.localeCompare(b.page.slug))
    .slice(0, 3)
    .map(({ page }) => ({ slug: page.slug, title: page.title, excerpt: excerptFor(page.body, words) }));
}
