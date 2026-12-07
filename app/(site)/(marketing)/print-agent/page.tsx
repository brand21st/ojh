import type { Metadata } from "next";
import Link from "next/link";
import {
  BellRing,
  CheckCircle2,
  Download,
  KeyRound,
  Printer,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { FinalCta } from "@/components/landing/final-cta";
import { PrintAgentDownloadButtons } from "@/components/print-agent/print-agent-download-buttons";
import { Container } from "@/components/ui/container";
import { SectionHeading } from "@/components/ui/section-heading";
import { printAgentRequirementsLine } from "@/lib/print-agent/download";
import { marketingMetadata } from "@/lib/seo/metadata";
import { getLatestPrintAgentRelease, resolvePrintAgentDownloads } from "@/modules/print-agent/releases";

export const metadata: Metadata = marketingMetadata({
  title: "PostBus Print Agent — Automatic India Post Label Printing",
  description:
    "Download the PostBus Print Agent for Windows and Mac. India Post shipping labels print automatically on your packing computer's label printer as soon as orders are booked.",
  path: "/print-agent",
});

const steps = [
  {
    icon: Download,
    title: "Install on the packing computer",
    description:
      "Download the installer on the computer your label printer is plugged into, and run it. No admin rights needed.",
  },
  {
    icon: KeyRound,
    title: "Pair it with PostBus",
    description:
      "The agent shows a short code. In PostBus open Settings → Printing, enter the code, and pick your label printer.",
  },
  {
    icon: Zap,
    title: "Labels print by themselves",
    description:
      "When an order is booked, its India Post label prints on that printer. Nothing to click, no PDFs to open.",
  },
] as const;

const features = [
  {
    icon: Printer,
    title: "Works with your printers",
    description:
      "Any printer installed on your Windows PC or Mac: USB, network or Wi‑Fi, including thermal label printers like TVS, TSC and Zebra with their driver.",
  },
  {
    icon: CheckCircle2,
    title: "Right size, every time",
    description:
      "Prints A6 and 4×6 labels and A4 sheets at the correct paper size, using the paper sizes your printer driver offers.",
  },
  {
    icon: RefreshCw,
    title: "Never prints twice",
    description:
      "Jobs queue safely while the computer is off and print once it is back. The same label is not printed twice.",
  },
  {
    icon: BellRing,
    title: "Runs quietly in the background",
    description:
      "It sits in the tray on Windows and the menu bar on Mac. A small notification tells you each time a label goes to the printer, and the status window shows any problem.",
  },
  {
    icon: ShieldCheck,
    title: "Secure pairing",
    description:
      "The agent only prints jobs for the workspace that approved it. You can disconnect a computer from PostBus at any time.",
  },
] as const;

function faqs(macAvailable: boolean) {
  return [
  {
    q: "Windows says “Windows protected your PC”. Is it safe?",
    a: "Yes. Windows shows this for new apps it has not seen often. Click More info, then Run anyway to install the PostBus Print Agent.",
  },
  {
    q: "Does the computer need to stay on?",
    a: "Labels print while the agent is running. If the computer is off, jobs wait and print when it is back on and connected.",
  },
  {
    q: "Is there a Mac version?",
    a: macAvailable
      ? "Yes — download for Mac above. Open the .dmg and drag PostBus Print Agent to Applications."
      : "The Mac version is on its way. Until then, Mac users can print labels from the Labels page in PostBus.",
  },
  {
    q: "Can I use more than one packing computer?",
    a: "Yes. Install the agent on each computer and pair them all. Choose which computer prints in Settings → Printing.",
  },
  ];
}

export default async function PrintAgentPage() {
  const downloads = resolvePrintAgentDownloads(await getLatestPrintAgentRelease());
  return (
    <>
      <section className="border-b border-border bg-white py-16 sm:py-20">
        <Container>
          <SectionHeading
            align="left"
            as="h1"
            eyebrow="PostBus Print Agent"
            title="Shipping labels that print themselves."
            description="Install the PostBus Print Agent on your packing computer. Every India Post label you book prints straight to your label printer — no PDFs to open, no clicks."
            className="max-w-3xl"
          />
          <PrintAgentDownloadButtons size="lg" className="mt-8" initial={downloads} />
          <p className="mt-4 text-sm text-muted">{printAgentRequirementsLine(downloads)}</p>
        </Container>
      </section>

      <section className="bg-surface py-16 sm:py-20">
        <Container>
          <SectionHeading align="left" eyebrow="Setup" title="Ready in three steps" className="max-w-2xl" />
          <ol className="mt-10 grid gap-5 md:grid-cols-3">
            {steps.map((step, index) => (
              <li key={step.title} className="rounded-[24px] border border-border bg-white p-6 card-shadow">
                <div className="mb-4 flex items-center gap-3">
                  <span className="flex size-8 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">
                    {index + 1}
                  </span>
                  <step.icon className="size-5 text-brand" aria-hidden />
                </div>
                <h2 className="text-lg font-semibold text-ink">{step.title}</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted">{step.description}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 text-sm text-muted">
            Already have PostBus?{" "}
            <Link href="/dashboard/settings?tab=printing" className="font-medium text-brand hover:underline">
              Open Settings → Printing
            </Link>
          </p>
        </Container>
      </section>

      <section className="bg-white py-16 sm:py-20">
        <Container>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((feature) => (
              <article key={feature.title} className="rounded-[24px] border border-border bg-white p-6 card-shadow">
                <feature.icon className="mb-4 size-5 text-brand" aria-hidden />
                <h2 className="text-lg font-semibold text-ink">{feature.title}</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted">{feature.description}</p>
              </article>
            ))}
          </div>
        </Container>
      </section>

      <section className="bg-surface py-16 sm:py-20">
        <Container>
          <SectionHeading align="left" eyebrow="Questions" title="Good to know" className="max-w-2xl" />
          <dl className="mt-10 grid gap-5 md:grid-cols-2">
            {faqs(downloads.mac !== null).map((item) => (
              <div key={item.q} className="rounded-[24px] border border-border bg-white p-6">
                <dt className="font-semibold text-ink">{item.q}</dt>
                <dd className="mt-2 text-sm leading-relaxed text-muted">{item.a}</dd>
              </div>
            ))}
          </dl>
        </Container>
      </section>

      <FinalCta />
    </>
  );
}
