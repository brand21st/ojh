import Link from "next/link";
import { Check } from "lucide-react";
import { SeoFaq } from "@/components/marketing/seo-faq";
import { buttonVariants } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import {
  breadcrumbJsonLd,
  faqJsonLd,
  serializeJsonLd,
  videoJsonLd,
  webPageJsonLd,
  type FaqEntry,
  type VideoEntry,
} from "@/lib/seo/json-ld";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";

type ContentSection = {
  title: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
};

/** Comparison or price table. The first cell of each row is its heading. */
type ContentTable = {
  title: string;
  intro: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  note?: string;
};

type Source = { label: string; href: string };

type RelatedLink = {
  href: string;
  label: string;
  description: string;
};

export function IntentPage({
  eyebrow,
  title,
  description,
  directAnswer,
  path,
  video,
  sections,
  tables = [],
  stepsTitle = "How the workflow works",
  steps,
  sources = [],
  faqs,
  relatedLinks,
}: {
  eyebrow: string;
  title: string;
  description: string;
  directAnswer: string;
  path: string;
  /** Self-hosted walkthrough with captions burned in. Files live in `public/videos`. */
  video?: VideoEntry;
  sections: readonly ContentSection[];
  tables?: readonly ContentTable[];
  stepsTitle?: string;
  steps: readonly { title: string; description: string }[];
  sources?: readonly Source[];
  faqs: readonly FaqEntry[];
  relatedLinks: readonly RelatedLink[];
}) {
  const schemas = [
    webPageJsonLd({ name: title, description, path }),
    breadcrumbJsonLd([
      { name: "Home", path: "/" },
      { name: eyebrow, path },
    ]),
    faqJsonLd(faqs),
    ...(video ? [videoJsonLd(video)] : []),
  ];

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(schemas) }}
      />
      <section className="border-b border-border bg-white py-14 sm:py-20">
        <Container className="max-w-5xl">
          <nav aria-label="Breadcrumb" className="mb-8 text-sm text-muted">
            <ol className="flex flex-wrap items-center gap-2">
              <li>
                <Link href="/" className="hover:text-brand hover:underline">
                  Home
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li aria-current="page" className="text-ink">
                {eyebrow}
              </li>
            </ol>
          </nav>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand">{eyebrow}</p>
          <h1 className="mt-4 max-w-4xl text-balance text-4xl font-extrabold tracking-tight text-ink sm:text-5xl lg:text-6xl">
            {title}
          </h1>
          <p className="mt-6 max-w-3xl text-lg leading-relaxed text-muted">{description}</p>
          <div className="mt-8 rounded-[24px] border border-brand/20 bg-brand/5 p-6 sm:p-7">
            <h2 className="text-lg font-bold text-ink">The short answer</h2>
            <p className="mt-2 leading-relaxed text-zinc-700">{directAnswer}</p>
          </div>
          <div className="mt-8 flex flex-wrap gap-3">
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
        </Container>
      </section>

      {video ? (
        <section className="border-b border-border bg-white py-16 sm:py-20">
          <Container className="max-w-5xl">
            <h2 className="text-3xl font-bold tracking-tight text-ink">{video.name}</h2>
            <p className="mt-4 max-w-3xl leading-relaxed text-muted">{video.description}</p>
            <video
              className="mt-8 aspect-video w-full rounded-[24px] border border-border bg-black"
              src={video.src}
              poster={video.poster}
              controls
              playsInline
              preload="none"
              aria-label={video.name}
            />
          </Container>
        </section>
      ) : null}

      <section className="bg-surface py-16 sm:py-20">
        <Container className="max-w-5xl">
          <div className="grid gap-6 lg:grid-cols-2">
            {sections.map((section) => (
              <article key={section.title} className="rounded-[24px] border border-border bg-white p-6 sm:p-8">
                <h2 className="text-2xl font-bold tracking-tight text-ink">{section.title}</h2>
                {section.paragraphs.map((paragraph) => (
                  <p key={paragraph} className="mt-4 leading-relaxed text-muted">
                    {paragraph}
                  </p>
                ))}
                {section.bullets ? (
                  <ul className="mt-5 space-y-3">
                    {section.bullets.map((bullet) => (
                      <li key={bullet} className="flex gap-3 text-sm leading-relaxed text-zinc-700">
                        <Check className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden="true" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
          </div>
        </Container>
      </section>

      {tables.length > 0 ? (
        <section className="border-t border-border bg-white py-16 sm:py-20">
          <Container className="max-w-5xl space-y-14">
            {tables.map((table) => (
              <div key={table.title}>
                <h2 className="text-3xl font-bold tracking-tight text-ink">{table.title}</h2>
                <p className="mt-4 max-w-3xl leading-relaxed text-muted">{table.intro}</p>
                <div
                  role="region"
                  aria-label={table.title}
                  tabIndex={0}
                  className="mt-6 overflow-x-auto rounded-[22px] border border-border"
                >
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead className="bg-surface text-ink">
                      <tr>
                        {table.columns.map((column) => (
                          <th key={column} scope="col" className="px-5 py-3 font-semibold">
                            {column}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {table.rows.map(([heading, ...cells]) => (
                        <tr key={heading}>
                          <th scope="row" className="px-5 py-3 font-semibold text-ink">
                            {heading}
                          </th>
                          {cells.map((cell, index) => (
                            <td key={table.columns[index + 1]} className="px-5 py-3 text-zinc-700">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {table.note ? (
                  <p className="mt-4 max-w-3xl text-sm leading-relaxed text-muted">{table.note}</p>
                ) : null}
              </div>
            ))}
          </Container>
        </section>
      ) : null}

      <section className="border-y border-border bg-white py-16 sm:py-20">
        <Container className="max-w-5xl">
          <h2 className="text-3xl font-bold tracking-tight text-ink">{stepsTitle}</h2>
          <ol className="mt-8 grid gap-5 md:grid-cols-2">
            {steps.map((step, index) => (
              <li key={step.title} className="rounded-[22px] border border-border p-6">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-brand">
                  Step {index + 1}
                </p>
                <h3 className="mt-2 text-xl font-semibold text-ink">{step.title}</h3>
                <p className="mt-2 leading-relaxed text-muted">{step.description}</p>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      <section className="bg-surface py-16 sm:py-20">
        <Container className="max-w-5xl">
          <h2 className="text-3xl font-bold tracking-tight text-ink">Related PostBus guides</h2>
          <div
            className={cn(
              "mt-8 grid gap-5 md:grid-cols-2",
              relatedLinks.length === 4 ? "lg:grid-cols-4" : "md:grid-cols-3",
            )}
          >
            {relatedLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded-[22px] border border-border bg-white p-6 transition hover:border-brand/30 hover:shadow-sm"
              >
                <h3 className="font-semibold text-ink">{link.label}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{link.description}</p>
                <span className="mt-4 inline-block text-sm font-semibold text-brand">
                  Learn more →
                </span>
              </Link>
            ))}
          </div>
          {sources.length > 0 ? (
            <div className="mt-10">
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
            </div>
          ) : null}
          <p className="mt-8 text-sm leading-relaxed text-muted">
            PostBus is independent shipping management software. It is not affiliated with,
            endorsed by, or part of India Post, Shopify or WooCommerce.
          </p>
        </Container>
      </section>

      <SeoFaq entries={faqs} />
    </>
  );
}
