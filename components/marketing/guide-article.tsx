import type { ReactNode } from "react";
import Link from "next/link";
import { ContentTable, type ContentTableData } from "@/components/marketing/content-table";
import { SeoFaq } from "@/components/marketing/seo-faq";
import { buttonVariants } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import {
  articleJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  serializeJsonLd,
  type FaqEntry,
} from "@/lib/seo/json-ld";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";

type GuideSection = {
  /** Used in the page address, for example #volumetric-weight. */
  id: string;
  title: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
  tables?: readonly Omit<ContentTableData, "intro">[];
  /** Text shown after the bullets and tables. */
  after?: string;
  /** Set `download` for a file in `public`. */
  link?: { href: string; label: string; download?: boolean };
};

const dateFormat = new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "UTC" });

export function GuideArticle({
  title,
  description,
  path,
  published,
  updated,
  directAnswer,
  tool,
  sections,
  sources,
  faqs,
  relatedLinks,
}: {
  title: string;
  description: string;
  path: string;
  /** YYYY-MM-DD */
  published: string;
  /** YYYY-MM-DD. Change it only when the figures or advice change. */
  updated: string;
  directAnswer: string;
  /** An interactive tool, shown before the contents list. */
  tool?: { id: string; title: string; intro: string; content: ReactNode };
  sections: readonly GuideSection[];
  sources: readonly { label: string; href: string }[];
  faqs: readonly FaqEntry[];
  relatedLinks: readonly { href: string; label: string; description: string }[];
}) {
  const schemas = [
    articleJsonLd({ title, description, path, published, updated }),
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: "Guides", path: "/guides" },
      { name: title, path },
    ]),
    faqJsonLd(faqs),
  ];

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(schemas) }}
      />
      <article className="bg-white py-14 sm:py-20">
        <Container className="max-w-3xl">
          <nav aria-label="Breadcrumb" className="mb-8 text-sm text-muted">
            <ol className="flex flex-wrap items-center gap-2">
              <li>
                <Link href="/" className="hover:text-brand hover:underline">
                  Home
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li>
                <Link href="/guides" className="hover:text-brand hover:underline">
                  Guides
                </Link>
              </li>
            </ol>
          </nav>
          <h1 className="text-balance text-4xl font-extrabold tracking-tight text-ink sm:text-5xl">
            {title}
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">{description}</p>
          <p className="mt-4 text-sm text-muted">
            By the PostBus team. Checked on{" "}
            <time dateTime={updated}>{dateFormat.format(new Date(updated))}</time>.
          </p>

          <div className="mt-8 rounded-[24px] border border-brand/20 bg-brand/5 p-6 sm:p-7">
            <h2 className="text-lg font-bold text-ink">The short answer</h2>
            <p className="mt-2 leading-relaxed text-zinc-700">{directAnswer}</p>
          </div>

          {tool ? (
            <section id={tool.id} className="mt-10 scroll-mt-24">
              <h2 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">{tool.title}</h2>
              <p className="mt-3 leading-relaxed text-zinc-700">{tool.intro}</p>
              {tool.content}
            </section>
          ) : null}

          <nav aria-label="In this guide" className="mt-8 rounded-[24px] border border-border p-6 sm:p-7">
            <h2 className="text-lg font-bold text-ink">In this guide</h2>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-zinc-700">
              {sections.map((section) => (
                <li key={section.id}>
                  <a href={`#${section.id}`} className="hover:text-brand hover:underline">
                    {section.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          {sections.map((section) => (
            <section key={section.id} id={section.id} className="mt-12 scroll-mt-24">
              <h2 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
                {section.title}
              </h2>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph} className="mt-4 leading-relaxed text-zinc-700">
                  {paragraph}
                </p>
              ))}
              {section.bullets ? (
                <ul className="mt-4 list-disc space-y-2 pl-5 leading-relaxed text-zinc-700 marker:text-brand">
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              ) : null}
              {section.tables?.map((table) => (
                <div key={table.title} className="mt-8">
                  <h3 className="text-lg font-semibold text-ink">{table.title}</h3>
                  <ContentTable table={table} />
                </div>
              ))}
              {section.after ? (
                <p className="mt-6 leading-relaxed text-zinc-700">{section.after}</p>
              ) : null}
              {section.link?.download ? (
                <a
                  href={section.link.href}
                  download
                  className={cn(buttonVariants({ variant: "primary", size: "lg" }), "mt-6 rounded-full")}
                >
                  {section.link.label}
                </a>
              ) : section.link ? (
                <Link
                  href={section.link.href}
                  className="mt-4 inline-block font-semibold text-brand hover:underline"
                >
                  {section.link.label}
                </Link>
              ) : null}
            </section>
          ))}

          <section className="mt-14 rounded-[24px] bg-surface p-6 sm:p-8">
            <h2 className="text-2xl font-bold tracking-tight text-ink">
              Ship on your own India Post account
            </h2>
            <p className="mt-3 leading-relaxed text-muted">
              PostBus brings in your store orders and books them with your India Post Customer ID.
              India Post keeps billing you for postage.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                href={siteConfig.getStartedUrl}
                className={cn(buttonVariants({ variant: "primary", size: "lg" }), "rounded-full")}
              >
                Start Free Trial
              </Link>
              <Link
                href="/pricing"
                className={cn(buttonVariants({ variant: "secondary", size: "lg" }), "rounded-full")}
              >
                View PostBus pricing
              </Link>
            </div>
          </section>

          <section className="mt-12">
            <h2 className="text-lg font-bold text-ink">Sources</h2>
            <ul className="mt-3 space-y-2 text-sm">
              {sources.map((source) => (
                <li key={source.href}>
                  <a href={source.href} rel="noopener" className="text-brand hover:underline">
                    {source.label}
                  </a>
                </li>
              ))}
            </ul>
            <p className="mt-6 text-sm leading-relaxed text-muted">
              PostBus is independent software. It is not affiliated with, endorsed by, or part of
              India Post.
            </p>
          </section>
        </Container>
      </article>

      <section className="border-t border-border bg-surface py-16 sm:py-20">
        <Container className="max-w-5xl">
          <h2 className="text-3xl font-bold tracking-tight text-ink">Read next</h2>
          <GuideCards links={relatedLinks} />
        </Container>
      </section>

      <SeoFaq entries={faqs} />
    </>
  );
}

export function GuideCards({
  links,
}: {
  links: readonly { href: string; label: string; description: string }[];
}) {
  return (
    <ul className="mt-8 grid gap-5 md:grid-cols-3">
      {links.map((link) => (
        <li key={link.href}>
          <Link
            href={link.href}
            className="block h-full rounded-[22px] border border-border bg-white p-6 transition hover:border-brand/30 hover:shadow-sm"
          >
            <h3 className="font-semibold text-ink">{link.label}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">{link.description}</p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
