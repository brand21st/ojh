"use client";

import { useState } from "react";
import { ChevronDown, Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import type { LayoutSection } from "@/modules/storefront/layout/schema";
import { faqEntries, type StoreFacts } from "@/modules/storefront/pages/facts";
import s from "./marketplace.module.css";

/** Sections made for website pages. They work on the home page too. */

/** Turns a merchant's link into an address for this host, or "" when it leads nowhere. */
type LinkFor = (href: string) => string;

export function ContactDetailsSection({ section, facts }: { section: LayoutSection<"contact_details">; facts: StoreFacts | null }) {
  const { title, body, showWhatsapp, showPhone, showEmail, showAddress } = section.settings;
  if (!facts) return null;
  const { whatsapp, phone, email, addressLines } = facts.contact;
  const links = [
    showWhatsapp && whatsapp ? { label: "WhatsApp", value: `+91 ${whatsapp}`, href: `https://wa.me/91${whatsapp}`, icon: <MessageCircle size={20} aria-hidden /> } : null,
    showPhone && phone ? { label: "Phone", value: phone, href: `tel:${phone.replace(/\s+/g, "")}`, icon: <Phone size={20} aria-hidden /> } : null,
    showEmail && email ? { label: "Email", value: email, href: `mailto:${email}`, icon: <Mail size={20} aria-hidden /> } : null,
  ].filter((item) => item !== null);
  const address = showAddress ? addressLines : [];
  if (!links.length && !address.length) return null;
  return (
    <section id={`section-${section.id}`} className={`${s.section} ${s.reading}`} aria-label={title || "Contact details"}>
      {title ? <h2>{title}</h2> : null}
      {body ? <p className={s.readingLead}>{body}</p> : null}
      <ul className={s.contactList}>
        {links.map((item) => (
          <li key={item.label}>
            <a href={item.href} {...(item.href.startsWith("https:") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
              <span className={s.promiseIcon}>{item.icon}</span>
              <span className={s.contactText}><span>{item.label}</span><strong>{item.value}</strong></span>
            </a>
          </li>
        ))}
        {address.length ? (
          <li>
            <span className={s.promiseIcon}><MapPin size={20} aria-hidden /></span>
            <span className={s.contactText}><span>Address</span><address>{address.map((line) => <span key={line}>{line}</span>)}</address></span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export function FaqSection({ section, facts, linkFor, pageTitle }: {
  section: LayoutSection<"faq">;
  facts: StoreFacts | null;
  linkFor: LinkFor;
  /** The heading already above this section, so an FAQ page does not say the same thing twice. */
  pageTitle?: string;
}) {
  const { title } = section.settings;
  const entries = faqEntries(section.settings, facts);
  if (!entries.length) return null;
  const repeated = title.toLowerCase() === pageTitle?.toLowerCase();
  return (
    <section id={`section-${section.id}`} className={`${s.section} ${s.reading}`} aria-label={title || "Questions and answers"}>
      {title && !repeated ? <h2>{title}</h2> : null}
      <div className={s.faq}>
        {entries.map(({ question, answer, link }, index) => (
          <details key={index}>
            <summary><span>{question}</span><ChevronDown size={18} aria-hidden /></summary>
            <div className={s.faqAnswer}>
              <p>{answer}</p>
              {link ? <a href={link.scope === "store" ? linkFor(link.href) : link.href}>{link.label}</a> : null}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}

export function ImageTextSection({ section, linkFor }: { section: LayoutSection<"image_text">; linkFor: LinkFor }) {
  const { title, body, imageUrl, imageAlt, side, ctaLabel, ctaHref } = section.settings;
  const [failedUrl, setFailedUrl] = useState("");
  const image = imageUrl.startsWith("#") || imageUrl === failedUrl ? "" : imageUrl;
  const href = ctaLabel && ctaHref ? linkFor(ctaHref) : "";
  if (!title && !body && !href && !image) return null;
  const external = /^https?:\/\//i.test(href);
  return (
    <section id={`section-${section.id}`} className={`${s.section} ${s.imageText}`} data-side={image ? side : undefined} aria-label={title || undefined}>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- merchant-supplied URL; next/image would need every host allow-listed.
        <img
          src={image}
          alt={imageAlt}
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(image)}
          // An image that failed before React took over sends no event.
          ref={(img) => { if (img?.complete && img.currentSrc && !img.naturalWidth) setFailedUrl(image); }}
        />
      ) : null}
      {title || body || href ? (
        <div className={s.imageTextCopy}>
          {title ? <h2>{title}</h2> : null}
          {body ? body.split(/\n{2,}/).map((paragraph, index) => <p key={index}>{paragraph}</p>) : null}
          {href ? <a className={s.primary} href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{ctaLabel}</a> : null}
        </div>
      ) : null}
    </section>
  );
}
