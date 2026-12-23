import { absoluteUrl } from "@/lib/seo/metadata";
import { siteConfig } from "@/lib/site-config";

export type FaqEntry = {
  q: string;
  a: string;
};

export function serializeJsonLd(value: unknown) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export const entityIds = {
  organization: `${siteConfig.url}/#organization`,
  website: `${siteConfig.url}/#website`,
  application: `${siteConfig.url}/#software-application`,
} as const;

export function siteEntityGraph() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": entityIds.organization,
        name: siteConfig.legalName,
        url: siteConfig.url,
        logo: absoluteUrl("/icon"),
        email: siteConfig.contactEmail,
        areaServed: {
          "@type": "Country",
          name: "India",
        },
        contactPoint: {
          "@type": "ContactPoint",
          contactType: "customer support",
          email: siteConfig.contactEmail,
          availableLanguage: ["English"],
          areaServed: siteConfig.country,
        },
      },
      {
        "@type": "WebSite",
        "@id": entityIds.website,
        name: siteConfig.name,
        url: siteConfig.url,
        description: siteConfig.description,
        inLanguage: siteConfig.language,
        publisher: { "@id": entityIds.organization },
      },
      {
        "@type": "SoftwareApplication",
        "@id": entityIds.application,
        name: siteConfig.name,
        applicationCategory: "BusinessApplication",
        applicationSubCategory: "Shipping management software",
        operatingSystem: "Web",
        url: siteConfig.url,
        description: siteConfig.description,
        inLanguage: siteConfig.language,
        provider: { "@id": entityIds.organization },
        audience: {
          "@type": "BusinessAudience",
          audienceType:
            "Ecommerce businesses using an existing India Post Customer ID",
        },
        featureList: [
          "Order management",
          "India Post shipment booking",
          "Shipping labels and barcode workflows",
          "AWB tracking updates",
          "Invoices",
          "Shipping analytics",
          "Shopify order sync",
          "WooCommerce order sync",
          "Manual order entry",
        ],
      },
    ],
  };
}

export function webPageJsonLd(input: {
  name: string;
  description: string;
  path: string;
}) {
  const url = absoluteUrl(input.path);

  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": `${url}#webpage`,
    url,
    name: input.name,
    description: input.description,
    inLanguage: siteConfig.language,
    isPartOf: { "@id": entityIds.website },
    about: { "@id": entityIds.application },
  };
}

export function breadcrumbJsonLd(items: readonly { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}

export function faqJsonLd(entries: readonly FaqEntry[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: entries.map((faq) => ({
      "@type": "Question",
      name: faq.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: faq.a,
      },
    })),
  };
}

export type VideoEntry = {
  name: string;
  description: string;
  /** Site-relative path to the MP4. */
  src: string;
  /** Site-relative path to the still shown before playback. */
  poster: string;
  /** ISO 8601 duration, for example PT1M29S. */
  duration: string;
  /** Date the video was first published, YYYY-MM-DD. */
  uploadDate: string;
};

export function videoJsonLd(video: VideoEntry) {
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: video.name,
    description: video.description,
    thumbnailUrl: [absoluteUrl(video.poster)],
    contentUrl: absoluteUrl(video.src),
    uploadDate: `${video.uploadDate}T00:00:00+05:30`,
    duration: video.duration,
    inLanguage: siteConfig.language,
    publisher: { "@id": entityIds.organization },
  };
}

export function articleJsonLd(input: {
  title: string;
  description: string;
  path: string;
  published: string;
  updated: string;
}) {
  const url = absoluteUrl(input.path);

  return {
    "@context": "https://schema.org",
    "@type": "Article",
    "@id": `${url}#article`,
    headline: input.title,
    description: input.description,
    image: absoluteUrl(siteConfig.ogImage),
    datePublished: input.published,
    dateModified: input.updated,
    inLanguage: siteConfig.language,
    mainEntityOfPage: url,
    author: { "@id": entityIds.organization },
    publisher: { "@id": entityIds.organization },
  };
}
