"use client";

import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight, Headset } from "lucide-react";
import { AiMark } from "@/components/ui/ai-mark";
import { ActionCard, type SidekickActionCard, type SidekickActionResult } from "@/components/sidekick/action-card";
import { cn } from "@/lib/utils";

export type SidekickMessage =
  | { id: string; role: "user" | "assistant" | "admin"; content: { text?: string }; createdAt: string }
  | { id: string; role: "action"; content: SidekickActionCard | SidekickActionOutcome; createdAt: string };

/** An outcome row whose card is no longer in this page of messages. */
type SidekickActionOutcome = {
  actionId: string;
  kind: string;
  status: "done" | "failed" | "cancelled";
  result: SidekickActionResult | null;
};

function isCard(content: SidekickActionCard | SidekickActionOutcome): content is SidekickActionCard {
  return "preview" in content && Boolean(content.preview);
}

/** Only an in-app dashboard path may become a link; anything else stays plain text. */
export function safeDashboardHref(href: string) {
  if (!/^\/dashboard(?:[/?#][^\s]*)?$/.test(href)) return null;
  if (href.includes("//") || href.includes("\\") || href.includes("..") || /%2e/i.test(href)) return null;
  let pathname: string;
  try {
    const url = new URL(href, "https://x.invalid");
    if (url.origin !== "https://x.invalid") return null;
    pathname = url.pathname;
  } catch {
    return null;
  }
  if (pathname !== "/dashboard" && !pathname.startsWith("/dashboard/")) return null;
  return href;
}

// [label](target), or a bare /dashboard path that starts a word (not the tail of a full URL).
const LINK_PATTERN = /\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)|(?<![^\s(])(\/dashboard(?:\/[A-Za-z0-9_-]+)*)(?![A-Za-z0-9_])/g;

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  const plain = text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
  for (const match of plain.matchAll(LINK_PATTERN)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(plain.slice(last, start));
    const [whole, label, target, bare] = match;
    const href = safeDashboardHref(bare ?? target ?? "");
    const key = `${keyPrefix}-${index++}`;
    if (href) {
      nodes.push(
        <Link key={key} href={href} prefetch={false} className="font-medium text-violet-700 underline-offset-2 hover:underline dark:text-violet-300">
          {bare ?? label}
        </Link>
      );
    } else if (label !== undefined) {
      // An outside link is shown, never clickable.
      nodes.push(`${label} (${target})`);
    } else {
      nodes.push(whole);
    }
    last = start + whole.length;
  }
  if (last < plain.length) nodes.push(plain.slice(last));
  return nodes;
}

const BULLET = /^\s*(?:[-*•])\s+/;

/** "Open: [Wallet](/dashboard/wallet), [Billing](/dashboard/billing)" → safe links for buttons, else null. */
export function openLinks(line: string): Array<{ label: string; href: string }> | null {
  const match = /^\s*Open:\s*(.+)$/i.exec(line);
  if (!match) return null;
  const links: Array<{ label: string; href: string }> = [];
  const rest = match[1].replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g, (_whole, label: string, target: string) => {
    const href = safeDashboardHref(target);
    if (href) links.push({ label: label.replace(/\*\*/g, ""), href });
    return href ? "" : _whole;
  });
  // Only a line made of links (and separators) becomes buttons.
  if (links.length === 0 || rest.replace(/\band\b|[\s,.;&|]+/gi, "") !== "") return null;
  return links;
}

function OpenButtons({ links }: { links: Array<{ label: string; href: string }> }) {
  return (
    <div className="flex flex-wrap gap-2 pt-1">
      {links.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          prefetch={false}
          className="inline-flex items-center gap-1 rounded-full border border-violet-500/25 bg-violet-500/[0.07] px-3.5 py-1.5 text-[13px] font-medium text-violet-700 transition-[background-color,scale] duration-150 hover:bg-violet-500/15 active:scale-95 dark:text-violet-300"
        >
          Open {link.label}
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      ))}
    </div>
  );
}

/** Plain text with line breaks, "-" / "*" / "•" bullets and in-app links. */
export function AnswerText({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = (key: number) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`ul-${key}`} className="list-disc space-y-1 pl-5">
        {bullets.map((item, index) => (
          <li key={index}>{inline(item, `li-${key}-${index}`)}</li>
        ))}
      </ul>
    );
    bullets = [];
  };
  lines.forEach((line, index) => {
    if (BULLET.test(line)) {
      bullets.push(line.replace(BULLET, ""));
      return;
    }
    flush(index);
    if (line.trim() === "") return;
    const buttons = openLinks(line);
    if (buttons) {
      blocks.push(<OpenButtons key={`open-${index}`} links={buttons} />);
      return;
    }
    blocks.push(<p key={`p-${index}`}>{inline(line.replace(/^#{1,6}\s+/, ""), `p-${index}`)}</p>);
  });
  flush(lines.length);
  return <div className="space-y-3 break-words">{blocks}</div>;
}

export function MessageList({
  messages,
  now,
  busy,
  decided,
  onConfirm,
  onCancel,
}: {
  messages: SidekickMessage[];
  now: number;
  busy: Record<string, boolean>;
  /** Outcomes from confirm/cancel in this session, used while the loaded card still says pending. */
  decided: Record<string, Pick<SidekickActionCard, "status" | "result">>;
  onConfirm: (actionId: string) => void;
  onCancel: (actionId: string) => void;
}) {
  return (
    <ol className="space-y-6" aria-label="Conversation">
      {messages.map((message) => {
        if (message.role === "user") {
          return (
            <li key={message.id} className="flex justify-end">
              <p className="sidekick-bubble max-w-[85%] whitespace-pre-wrap break-words rounded-3xl rounded-br-lg px-4 py-2.5 text-[15px] leading-relaxed">
                {message.content.text ?? ""}
              </p>
            </li>
          );
        }
        if (message.role === "assistant" || message.role === "admin") {
          const team = message.role === "admin";
          return (
            <li key={message.id} className="sidekick-rise flex gap-3">
              {team ? (
                <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-background">
                  <Headset className="size-3" />
                </span>
              ) : (
                <AiMark size="sm" className="size-6 rounded-full" />
              )}
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-[13px] font-medium leading-6 text-muted">{team ? "PostBus team" : "Sidekick"}</p>
                <div
                  className={cn(
                    "max-w-[68ch] text-[15px] leading-relaxed text-ink",
                    team && "rounded-2xl border border-border bg-surface-soft px-4 py-3"
                  )}
                >
                  <AnswerText text={message.content.text ?? ""} />
                </div>
              </div>
            </li>
          );
        }
        if (message.role === "action") {
          const content = message.content;
          if (isCard(content)) {
            const override = decided[content.actionId];
            const card = override && content.status === "pending" ? { ...content, ...override } : content;
            return (
              <li key={message.id} className="sidekick-rise pl-9">
                <ActionCard
                  card={card}
                  createdAt={message.createdAt}
                  now={now}
                  busy={Boolean(busy[content.actionId])}
                  onConfirm={() => onConfirm(content.actionId)}
                  onCancel={() => onCancel(content.actionId)}
                />
              </li>
            );
          }
          const label = content.status === "done" ? "Done" : content.status === "failed" ? "Failed" : "Cancelled";
          return (
            <li key={message.id} className="pl-9 text-[13px] text-muted">
              {label}
              {content.result?.message ? <Fragment>: {content.result.message}</Fragment> : null}
            </li>
          );
        }
        return null;
      })}
    </ol>
  );
}
