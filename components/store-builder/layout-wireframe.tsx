import type { CSSProperties, ReactNode } from "react";
import type { LayoutBlock, StoreLayoutPreset } from "@/modules/storefront/layout/layouts";
import type { LayoutSection, LayoutTokens, SectionType } from "@/modules/storefront/layout/schema";
import { Line, Moving, Panel, Photo, Pill } from "./section-picture";
import styles from "./store-builder.module.css";
import { cardStyle, FONT_STACK, RADIUS, thumbColors } from "./theme-tokens";

/** The small picture of a layout on its card: one drawing per block, in the colours of a store. */

type Look = ReturnType<typeof lookOf>;
type Draw = (look: Look) => ReactNode;
/** 160 wide, made of the same parts as those in the Add section window. A `wide` one goes from edge to edge, as the section does in the store. */
type Picture = { height: number; content: ReactNode; wide: boolean };

/** The parts that the older layouts' drawings are made of. */
export function lookOf(tokens: LayoutTokens) {
  const colors = thumbColors(tokens);
  const radius = RADIUS[tokens.radius];
  const soft = (percent: number): CSSProperties => ({ background: `color-mix(in srgb, ${tokens.accent} ${percent}%, ${colors.photo})`, borderRadius: radius });
  const line = (width: string, opacity = 0.2) => <span className="block h-1 rounded-sm" style={{ width, background: colors.ink, opacity }} />;
  const button = <span className="block h-2 w-8" style={{ background: tokens.accent, borderRadius: radius }} />;
  const card: CSSProperties = { ...cardStyle(tokens.card, colors), borderRadius: radius };
  const products = (count: number, ranked = false) => (
    <div className="grid grid-cols-4 gap-1">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="relative p-0.5" style={card}>
          <div className="aspect-square" style={soft(10 + (i % 4) * 5)} />
          <span className="mt-0.5 block h-0.5 w-3/4 rounded-sm" style={{ background: colors.text }} />
          {ranked ? <Rank /> : null}
        </div>
      ))}
    </div>
  );
  const squares = (ranked = false) => <div className="grid grid-cols-3 gap-1">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="relative aspect-square" style={soft(10 + (i % 3) * 6)}>{ranked ? <Rank /> : null}</div>)}</div>;
  const Rank = () => <span className="absolute left-1 top-1 size-1.5 rounded-full" style={{ background: tokens.accent }} />;
  return { tokens, colors, radius, soft, line, button, card, products, squares, heading: line("38%", 0.45) };
}

const titled = (draw: Draw): Draw => function Titled(look) {
  return <div className="space-y-1">{look.heading}{draw(look)}</div>;
};
const picture = (height: number, content: ReactNode, wide = false): Picture => ({ height, content, wide });
const times = (count: number, draw: (index: number) => ReactNode) => Array.from({ length: count }, (_, index) => <Moving key={index} how="rise" at={index}>{draw(index)}</Moving>);

const HEROES: Record<LayoutSection<"hero">["settings"]["style"], Draw | Picture> = {
  covers: ({ tokens, radius }) => <div className="flex h-11 flex-col justify-end gap-1 p-1.5" style={{ background: `linear-gradient(135deg, ${tokens.accent}, ${tokens.secondary})`, borderRadius: radius }}><span className="h-1.5 w-1/2 rounded-sm bg-white/90" /><span className="h-1 w-1/3 rounded-sm bg-white/60" /></div>,
  intro: ({ line, button }) => <div className="flex h-10 flex-col items-center justify-center gap-1">{line("50%", 0.6)}{line("35%")}{button}</div>,
  split: ({ soft, line, button }) => <div className="grid h-12 grid-cols-2 gap-1"><div style={soft(30)} /><div className="flex flex-col justify-center gap-1 pl-1">{line("80%", 0.6)}{line("55%")}{button}</div></div>,
  statement: ({ soft, colors }) => <div className="flex h-12 flex-col justify-end gap-1 p-1.5" style={{ ...soft(35), background: `linear-gradient(180deg, #a1a1aa, ${colors.block})` }}><span className="h-2 w-4/5 rounded-sm bg-white/90" /><span className="h-2 w-3/5 rounded-sm bg-white/90" /></div>,
  profile: ({ tokens, colors, line, button }) => (
    <div className="flex items-center gap-2 border-b pb-1.5" style={{ borderColor: colors.edge }}>
      <span className="size-9 shrink-0 rounded-full border-2" style={{ borderColor: tokens.accent, background: colors.card }} />
      <div className="flex-1 space-y-1">{line("45%", 0.6)}<div className="flex gap-2">{line("18%", 0.35)}{line("18%", 0.35)}</div>{line("70%", 0.15)}{button}</div>
    </div>
  ),
  moving: picture(64, (
    <>
      <Photo x={0} y={0} w={160} h={64} tone={2} r={0} />
      <Moving how="swap"><Photo x={0} y={0} w={160} h={64} tone={1} r={0} /></Moving>
      <Moving how="rise"><Line x={10} y={28} w={66} h={6} light /></Moving>
      <Moving how="rise" at={1}><Line x={10} y={38} w={42} h={6} light /></Moving>
      <Moving how="rise" at={2}><Pill x={10} y={49} h={7} light /></Moving>
    </>
  ), true),
  duo: picture(56, (
    <>
      <Moving how="rise"><Line x={0} y={12} w={60} h={6} strong /></Moving>
      <Moving how="rise" at={1}><Line x={0} y={22} w={44} h={6} strong /><Line x={0} y={33} w={52} /></Moving>
      <Moving how="rise" at={2}><Pill x={0} y={41} /></Moving>
      <Moving how="rise" at={1}><Photo x={74} y={0} w={52} h={56} tone={1} /></Moving>
      <Moving how="rise" at={2}><Photo x={131} y={14} w={29} h={36} tone={2} /></Moving>
    </>
  )),
};

const CATEGORIES: Record<LayoutSection<"category_grid">["settings"]["style"], Draw> = {
  tiles: titled(({ soft }) => <div className="grid grid-cols-4 gap-1">{[0, 1, 2, 3].map((i) => <div key={i} className="aspect-square" style={soft(12 + i * 5)} />)}</div>),
  round: titled(({ soft }) => <div className="flex gap-1.5">{[0, 1, 2, 3, 4].map((i) => <span key={i} className="size-5 shrink-0" style={{ ...soft(15 + i * 6), borderRadius: "999px" }} />)}</div>),
  photo: titled(({ soft, line }) => <div className="grid grid-cols-3 gap-1">{[0, 1, 2].map((i) => <div key={i} className="space-y-0.5"><div className="aspect-[4/5]" style={soft(15 + i * 8)} />{line("50%", 0.3)}</div>)}</div>),
  mosaic: titled(({ soft }) => <div className="grid h-12 grid-cols-3 grid-rows-2 gap-1"><div className="col-span-2 row-span-2" style={soft(30)} /><div style={soft(15)} /><div style={soft(20)} /></div>),
  rows: titled(({ soft }) => <>{[0, 1].map((r) => <div key={r} className="grid grid-cols-5 gap-1"><div className="aspect-[3/4]" style={soft(35)} />{[0, 1, 2, 3].map((i) => <div key={i} className="aspect-[3/4]" style={soft(10 + i * 4)} />)}</div>)}</>),
};

const VIDEOS: Record<LayoutSection<"video_shopping">["settings"]["layout"], Draw> = {
  reels: titled(({ radius }) => <div className="grid grid-cols-4 gap-1">{[0, 1, 2, 3].map((i) => <div key={i} className="relative aspect-[9/16] bg-zinc-800" style={{ borderRadius: radius }}><span className="absolute inset-x-0.5 bottom-0.5 h-1.5 rounded-sm bg-white/80" /></div>)}</div>),
  grid: titled(({ radius }) => <div className="grid grid-cols-2 gap-1">{[0, 1].map((i) => <div key={i} className="aspect-video bg-zinc-800" style={{ borderRadius: radius }} />)}</div>),
};

const FEATURED: Record<LayoutSection<"featured_products">["settings"]["display"], Draw | Picture> = {
  rail: titled(({ products }) => products(4)),
  grid: titled(({ squares }) => squares()),
  tall: picture(66, <><Line x={0} y={0} w={60} h={3} strong />{times(4, (i) => <><Photo x={i * 48} y={8} w={44} h={50} tone={i} /><Line x={i * 48} y={62} w={30} /></>)}</>),
};

const BEST_SELLERS: Record<LayoutSection<"best_sellers">["settings"]["display"], Draw> = {
  rail: titled(({ products }) => products(4, true)),
  grid: titled(({ squares }) => squares(true)),
};

const COUNTDOWNS: Record<LayoutSection<"countdown">["settings"]["style"], Draw | Picture> = {
  standard: ({ colors, radius }) => <div className="flex h-8 items-center justify-between px-1.5" style={{ background: colors.block, borderRadius: radius }}><span className="h-1.5 w-1/3 rounded-sm bg-white/80" /><span className="flex gap-0.5">{[0, 1, 2].map((i) => <span key={i} className="size-3.5 rounded-sm bg-white/20" />)}</span></div>,
  festive: picture(62, (
    <>
      <rect width={160} height={62} fill="var(--brand)" />
      {[[14, 12], [38, 40], [58, 8], [104, 11], [126, 44], [146, 18]].map(([x, y], i) => <Moving key={i} how="drop" at={i}><ellipse cx={x} cy={y} rx={4} ry={2.5} fill="#ffd37a" transform={`rotate(${i * 35} ${x} ${y})`} /></Moving>)}
      <Moving how="rise"><rect x={42} y={21} width={76} height={6} rx={3} fill="#fff3df" /></Moving>
      <Moving how="rise" at={1}><rect x={56} y={32} width={48} height={3} rx={1.5} fill="#fff3df" opacity={0.7} /></Moving>
      <Moving how="rise" at={2}><rect x={66} y={42} width={28} height={8} rx={4} fill="#ffd37a" /></Moving>
    </>
  ), true),
};

const PLAIN: Record<Exclude<SectionType, "hero" | "category_grid" | "video_shopping" | "featured_products" | "best_sellers" | "countdown">, Draw | Picture> = {
  profile_tabs: ({ colors }) => <div className="grid grid-cols-4 border-y" style={{ borderColor: colors.edge }}>{[0, 1, 2, 3].map((i) => <span key={i} className="flex justify-center py-1" style={i === 0 ? { borderBottom: `1.5px solid ${colors.ink}` } : undefined}><span className="size-1.5 rounded-sm" style={{ background: colors.ink, opacity: i === 0 ? 0.7 : 0.25 }} /></span>)}</div>,
  trust_badges: ({ tokens, colors }) => <div className="grid grid-cols-3 gap-1">{[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-0.5 rounded-sm p-0.5" style={{ background: colors.panel }}><span className="size-1.5 rounded-full" style={{ background: tokens.accent }} /><span className="h-0.5 flex-1 rounded-sm" style={{ background: colors.text }} /></div>)}</div>,
  promo_banner: ({ tokens, colors, radius }) => <div className="flex h-7 items-center justify-between px-1.5" style={{ background: tokens.accent, borderRadius: radius }}><span className="h-1.5 w-1/2 rounded-sm opacity-90" style={{ background: colors.onAccent }} /><span className="h-2.5 w-6" style={{ background: colors.onAccent, borderRadius: radius }} /></div>,
  testimonials: titled(({ tokens, colors, line }) => <div className="grid grid-cols-3 gap-1">{[0, 1, 2].map((i) => <div key={i} className="space-y-0.5 rounded-sm p-1" style={{ background: colors.panel }}><span className="block h-0.5 w-1/2 rounded-sm" style={{ background: tokens.accent }} />{line("90%", 0.15)}{line("70%", 0.15)}</div>)}</div>),
  rich_text: ({ heading, line }) => <div className="space-y-0.5 px-3 py-1">{heading}{line("100%", 0.15)}{line("92%", 0.15)}{line("70%", 0.15)}</div>,
  bundles: titled(({ card, soft }) => <div className="grid grid-cols-2 gap-1">{[0, 1].map((i) => <div key={i} className="flex gap-0.5 p-0.5" style={card}>{[0, 1, 2].map((j) => <span key={j} className="aspect-square flex-1" style={soft(12 + j * 6)} />)}</div>)}</div>),
  catalog: titled(({ colors, products }) => <><span className="block h-2 w-full rounded-sm" style={{ background: colors.panel }} />{products(8)}</>),
  upsell: picture(44, <><Photo x={0} y={0} w={50} h={44} tone={2} />{times(2, (i) => <><Photo x={60} y={i * 23} w={21} h={21} tone={i} /><Line x={88} y={5 + i * 23} w={56} /><Line x={88} y={12 + i * 23} w={28} strong /></>)}</>),
  collection: picture(46, <><Line x={0} y={1} w={58} h={4} strong /><Pill x={134} y={0} h={6} />{times(3, (i) => <Photo x={i * 55} y={12} w={50} h={34} tone={i} />)}</>),
  image_text: picture(46, <><Photo x={0} y={0} w={72} h={46} tone={1} /><Line x={82} y={6} w={56} h={5} strong /><Line x={82} y={16} w={74} /><Line x={82} y={23} w={62} /><Pill x={82} y={34} /></>),
  faq: picture(42, times(3, (i) => <><Panel x={1} y={1 + i * 14} w={158} h={11} /><Line x={7} y={5 + i * 14} w={[76, 60, 88][i]} strong /><Pill x={148} y={5 + i * 14} w={5} h={3} /></>)),
  contact_details: picture(34, <><Line x={0} y={0} w={56} h={4} strong />{times(3, (i) => <><circle cx={8 + i * 55} cy={22} r={7} fill="var(--brand)" opacity={0.5} /><Line x={19 + i * 55} y={17} w={24} strong /><Line x={19 + i * 55} y={24} w={30} /></>)}</>),
  photo_strip: picture(40, <Moving how="slide">{Array.from({ length: 7 }, (_, i) => <Photo key={i} x={i * 50 - 14} y={0} w={46} h={40} tone={i} />)}</Moving>, true),
  scrolling_words: picture(24, <Moving how="slide">{[0, 1, 2, 3, 4].map((i) => <text key={i} x={6 + i * 75} y={19} fontSize={19} fontWeight={800} textLength={69} fill="var(--ink)">Woven ✦</text>)}</Moving>, true),
  product_spotlight: picture(58, (
    <>
      <Moving how="rise"><Photo x={0} y={0} w={78} h={58} tone={1} /></Moving>
      <Moving how="rise" at={1}><Line x={88} y={9} w={66} h={5} strong /><Line x={88} y={19} w={50} /></Moving>
      <Moving how="rise" at={2}><Line x={88} y={30} w={24} h={4} strong /><Pill x={88} y={41} w={44} h={10} /></Moving>
    </>
  )),
  before_after: picture(48, (
    <>
      <Photo x={0} y={0} w={160} h={48} tone={2} />
      <Moving how="wipe"><rect width={68} height={48} fill="var(--card)" /><rect width={68} height={48} fill="var(--ink)" opacity={0.25} /></Moving>
      <Moving how="handle"><rect x={67} width={2} height={48} fill="var(--card)" /><circle cx={68} cy={24} r={7} fill="var(--card)" stroke="var(--border)" /><path d="M66 21l-3 3l3 3M70 21l3 3l-3 3" fill="none" stroke="var(--ink)" strokeWidth={1.5} /></Moving>
    </>
  )),
  shop_look: picture(56, (
    <>
      <Photo x={0} y={0} w={104} h={56} tone={1} />
      {[[36, 20], [76, 38]].map(([x, y], i) => (
        <g key={i}><Moving how="ping" at={i}><circle cx={x} cy={y} r={5} fill="var(--card)" opacity={0.6} /></Moving><circle cx={x} cy={y} r={4} fill="var(--card)" /><circle cx={x} cy={y} r={1.8} fill="var(--brand)" /></g>
      ))}
      <Moving how="rise" at={2}><Panel x={112} y={8} w={47} h={40} /><Photo x={117} y={13} w={18} h={18} tone={2} /><Line x={117} y={36} w={34} /><Line x={117} y={41} w={18} strong /></Moving>
    </>
  )),
  tile_mosaic: picture(56, [{ x: 0, y: 0, w: 78, h: 56 }, { x: 82, y: 0, w: 78, h: 26 }, { x: 82, y: 30, w: 37, h: 26 }, { x: 123, y: 30, w: 37, h: 26 }].map((box, i) => <Moving key={i} how="rise" at={i}><Photo {...box} tone={i} /></Moving>)),
  story_steps: picture(54, (
    <>
      <Moving how="rise"><Photo x={0} y={0} w={70} h={54} tone={1} /></Moving>
      {times(3, (i) => <><circle cx={84} cy={9 + i * 18} r={4} fill="var(--brand)" opacity={i ? 0.45 : 1} /><Line x={94} y={5 + i * 18} w={42} strong={i === 0} /><Line x={94} y={11 + i * 18} w={60} /></>)}
    </>
  )),
};

/** Three across, a hair apart, each with its price. */
const photoGrid = (tone: number) => picture(107, [0, 1, 2, 3, 4, 5].map((i) => {
  const [x, y] = [(i % 3) * 53.75, Math.floor(i / 3) * 53.75];
  return <Moving key={i} how="rise" at={4 + i}><Photo x={x} y={y} w={52.5} h={52.5} tone={i + tone} r={0} /><Pill x={x + 4} y={y + 43} w={18} h={6} light /></Moving>;
}));
/** Drawn as one page that is being used: these take the place of the usual drawings. */
const PROFILE_PAGE: Partial<Record<SectionType, Picture>> = {
  category_grid: picture(28, [0, 1, 2, 3, 4].map((i) => (
    <g key={i}>
      <circle cx={14 + i * 33} cy={14} r={12.5} fill="none" stroke="var(--border)" strokeWidth={1.5} />
      <Moving how="ring" at={i}><circle cx={14 + i * 33} cy={14} r={12.5} fill="none" stroke="var(--brand)" strokeWidth={2} /></Moving>
      <circle cx={14 + i * 33} cy={14} r={9.5} fill="var(--brand)" opacity={0.22 + (i % 3) * 0.16} />
    </g>
  ))),
  profile_tabs: picture(16, (
    <>
      <rect width={160} height={0.75} fill="var(--border)" />
      <rect y={15.25} width={160} height={0.75} fill="var(--border)" />
      {[0, 1, 2, 3].map((i) => <Line key={i} x={9 + i * 40} y={6.5} w={22} strong={i === 0} />)}
      <Moving how="tab"><rect x={4} y={14} width={32} height={2} rx={1} fill="var(--brand)" /></Moving>
    </>
  )),
  featured_products: photoGrid(0),
  best_sellers: photoGrid(1),
};

function drawingOf(block: LayoutBlock): Draw | Picture {
  switch (block.type) {
    case "hero": return HEROES[block.style];
    case "category_grid": return CATEGORIES[block.style];
    case "video_shopping": return VIDEOS[block.style];
    case "featured_products": return FEATURED[block.display ?? "rail"];
    case "best_sellers": return BEST_SELLERS[block.display ?? "rail"];
    case "countdown": return COUNTDOWNS[block.style ?? "standard"];
    default: return PLAIN[block.type];
  }
}

export function WireBlock({ block, look, at = 0, drawing = drawingOf(block) }: { block: LayoutBlock; look: Look; at?: number; drawing?: Draw | Picture }) {
  if (typeof drawing === "function") return <div className="px-2.5 py-1.5" data-move="rise" style={{ "--at": at } as CSSProperties}>{drawing(look)}</div>;
  return <div className={drawing.wide ? "py-1 first:pt-0" : "px-2.5 py-1.5"}><svg viewBox={`0 0 160 ${drawing.height}`} className={styles.picture}>{drawing.content}</svg></div>;
}

export function LayoutWireframe({ layout, tokens, storeName }: { layout: StoreLayoutPreset; tokens: LayoutTokens; storeName: string }) {
  const look = lookOf(tokens);
  const { colors } = look;
  const profile = layout.blocks.some((block) => block.type === "hero" && block.style === "profile");
  // The drawings from the Add section window use the dashboard's colours, which here are the store's.
  const palette = { "--brand": tokens.accent, "--ink": colors.ink, "--card": colors.card, "--border": colors.edge } as CSSProperties;
  return (
    <div aria-hidden className="relative aspect-[4/5] w-full overflow-hidden" style={{ ...palette, background: tokens.background, color: colors.ink, fontFamily: FONT_STACK[tokens.font] }}>
      {layout.announcement === "marquee" ? <div className="h-2 w-full" style={{ background: colors.block }} /> : null}
      <div className="flex items-center gap-1 border-b px-2.5 py-1" style={{ background: colors.bar, borderColor: colors.edge }}>
        <span className="grid size-3 place-items-center text-[6px] font-bold" style={{ background: tokens.accent, color: colors.onAccent, borderRadius: RADIUS[tokens.radius] }}>{storeName.charAt(0).toUpperCase()}</span>
        <span className="truncate text-[8px] font-bold" style={{ fontFamily: FONT_STACK[tokens.headingFont] }}>{storeName}</span>
      </div>
      <div>{layout.blocks.map((block, index) => <WireBlock key={`${block.type}-${index}`} block={block} look={look} at={index} drawing={profile ? PROFILE_PAGE[block.type] : undefined} />)}</div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8" style={{ background: `linear-gradient(transparent, ${tokens.background})` }} />
    </div>
  );
}
