import type { CSSProperties, ReactNode } from "react";
import styles from "./store-builder.module.css";

/**
 * Small drawings of the sections in the Add section window. `data-move` names how a part moves while the card is
 * pointed at or focused (store-builder.module.css). At rest every drawing is complete. The layout cards draw with the
 * same parts (layout-wireframe.tsx).
 */

type Move = "drop" | "rise" | "grow" | "swap" | "slide" | "wipe" | "handle" | "ping" | "ring" | "tab";
type Box = { x: number; y: number; w: number; h: number };

export const Moving = ({ how, at = 0, children }: { how: Move; at?: number; children: ReactNode }) => <g data-move={how} style={{ "--at": at } as CSSProperties}>{children}</g>;

const TONES = [0.22, 0.38, 0.55];
/** A photo: a tinted area with a sun and hills once it is large enough to show them. */
export function Photo({ x, y, w, h, tone = 0, r = 3 }: Box & { tone?: number; r?: number }) {
  const large = w >= 30 && h >= 24;
  return (
    <>
      <rect x={x} y={y} width={w} height={h} rx={r} fill="var(--card)" />
      <rect x={x} y={y} width={w} height={h} rx={r} fill="var(--brand)" opacity={TONES[tone % TONES.length]} />
      {large ? (
        <g fill="var(--card)" opacity={0.7}>
          <circle cx={x + w * 0.74} cy={y + h * 0.28} r={Math.min(w, h) * 0.09} />
          <path d={`M${x + w * 0.1} ${y + h * 0.86}L${x + w * 0.38} ${y + h * 0.48}L${x + w * 0.56} ${y + h * 0.7}L${x + w * 0.68} ${y + h * 0.56}L${x + w * 0.9} ${y + h * 0.86}Z`} />
        </g>
      ) : null}
    </>
  );
}
export const Line = ({ x, y, w, h = 3, strong = false, light = false }: { x: number; y: number; w: number; h?: number; strong?: boolean; light?: boolean }) => (
  <rect x={x} y={y} width={w} height={h} rx={h / 2} fill={light ? "var(--card)" : "var(--ink)"} opacity={light ? 0.95 : strong ? 0.7 : 0.25} />
);
export const Pill = ({ x, y, w = 26, h = 8, light = false }: { x: number; y: number; w?: number; h?: number; light?: boolean }) => <rect x={x} y={y} width={w} height={h} rx={h / 2} fill={light ? "var(--card)" : "var(--brand)"} />;
export const Panel = ({ x, y, w, h }: Box) => <rect x={x} y={y} width={w} height={h} rx={4} fill="var(--card)" stroke="var(--border)" />;
const each = (count: number, draw: (index: number) => ReactNode, how: Move = "rise") => Array.from({ length: count }, (_, index) => <Moving key={index} how={how} at={index}>{draw(index)}</Moving>);
const Title = ({ w = 44 }: { w?: number }) => <Line x={12} y={12} w={w} h={4} strong />;

function Product({ x, y, w, h, tone = 0 }: Box & { tone?: number }) {
  return <><Photo x={x} y={y} w={w} h={h} tone={tone} /><Line x={x} y={y + h + 5} w={w * 0.8} /><Line x={x} y={y + h + 11} w={w * 0.45} strong /></>;
}
const productRow = (title: ReactNode) => <>{title}{each(4, (i) => <Product x={12 + i * 35} y={24} w={31} h={38} tone={i} />)}</>;

/** One per pick, by its key. */
export const SECTION_PICTURES: Record<string, ReactNode> = {
  moving_hero: (
    <>
      <Photo x={0} y={0} w={160} h={96} tone={2} r={0} />
      <Moving how="swap"><Photo x={0} y={0} w={160} h={96} tone={1} r={0} /></Moving>
      <Moving how="rise"><Line x={14} y={50} w={70} h={7} light /></Moving>
      <Moving how="rise" at={1}><Line x={14} y={62} w={46} h={7} light /></Moving>
      <Moving how="rise" at={2}><Pill x={14} y={76} light /></Moving>
    </>
  ),
  hero: (
    <>
      <Photo x={10} y={12} w={140} h={72} tone={2} r={6} />
      <Moving how="rise"><Line x={22} y={42} w={60} h={6} light /></Moving>
      <Moving how="rise" at={1}><Line x={22} y={53} w={40} light /></Moving>
      <Moving how="rise" at={2}><Pill x={22} y={64} light /></Moving>
    </>
  ),
  profile_tabs: (
    <>
      <circle cx={80} cy={28} r={14} fill="var(--brand)" opacity={0.4} />
      <Line x={56} y={48} w={48} h={4} strong />
      {each(4, (i) => <Line x={18 + i * 34} y={70} w={22} strong={i === 0} />)}
      <Moving how="grow"><Pill x={14} y={80} w={30} h={3} /></Moving>
    </>
  ),
  featured_products: productRow(<Title />),
  best_sellers: (
    <>
      <Title w={36} />
      {each(3, (i) => (
        <>
          <Product x={12 + i * 47} y={24} w={42} h={40} tone={2 - i} />
          <circle cx={20 + i * 47} cy={32} r={6} fill="var(--ink)" />
          <text x={20 + i * 47} y={35} fontSize={8} fontWeight={700} textAnchor="middle" fill="var(--card)">{i + 1}</text>
        </>
      ))}
    </>
  ),
  product_spotlight: (
    <>
      <Moving how="rise"><Photo x={12} y={12} w={66} h={72} tone={1} r={5} /></Moving>
      <Moving how="rise" at={1}><Line x={90} y={24} w={54} h={5} strong /><Line x={90} y={35} w={42} /></Moving>
      <Moving how="rise" at={2}><Line x={90} y={48} w={24} h={5} strong /><Pill x={90} y={64} w={40} h={11} /></Moving>
    </>
  ),
  category_grid: <><Title />{each(4, (i) => <><Photo x={12 + i * 35} y={26} w={31} h={31} tone={i} r={16} /><Line x={18 + i * 35} y={65} w={19} /></>)}</>,
  collection: <><Title w={56} /><Pill x={122} y={10} />{each(3, (i) => <Product x={12 + i * 47} y={26} w={42} h={38} tone={i} />)}</>,
  bundles: (
    <>
      <Panel x={12} y={16} w={136} h={64} />
      <Moving how="rise"><Photo x={22} y={26} w={34} h={34} /></Moving>
      <Moving how="rise" at={1}><path d="M64 43h10M69 38v10" stroke="var(--ink)" strokeWidth={2} /><Photo x={82} y={26} w={34} h={34} tone={1} /></Moving>
      <Moving how="rise" at={2}><Pill x={121} y={38} w={21} h={10} /></Moving>
      <Line x={22} y={68} w={56} strong />
    </>
  ),
  upsell: (
    <>
      <Photo x={12} y={14} w={56} h={68} tone={2} r={5} />
      {each(3, (i) => <><Photo x={80} y={14 + i * 24} w={20} h={20} tone={i} /><Line x={106} y={19 + i * 24} w={38} /><Line x={106} y={26 + i * 24} w={20} strong /></>)}
    </>
  ),
  video_shopping: (
    <>
      {each(3, (i) => (
        <>
          <rect x={14 + i * 46} y={12} width={40} height={72} rx={5} fill="var(--ink)" opacity={0.75} />
          <path d={`M${30 + i * 46} 34l11 7l-11 7z`} fill="var(--card)" />
          <rect x={18 + i * 46} y={66} width={32} height={13} rx={3} fill="var(--card)" /><Line x={22 + i * 46} y={71} w={20} />
        </>
      ))}
    </>
  ),
  photo_strip: <Moving how="slide">{Array.from({ length: 6 }, (_, i) => <Photo key={i} x={6 + i * 50} y={22} w={44} h={52} tone={i} r={5} />)}</Moving>,
  tile_mosaic: (
    <>
      {[{ x: 12, y: 12, w: 66, h: 72 }, { x: 83, y: 12, w: 65, h: 33 }, { x: 83, y: 50, w: 30, h: 34 }, { x: 118, y: 50, w: 30, h: 34 }].map((box, i) => (
        <Moving key={i} how="rise" at={i}><Photo {...box} tone={i} r={4} /></Moving>
      ))}
    </>
  ),
  shop_look: (
    <>
      <Photo x={12} y={10} w={84} h={76} tone={1} r={5} />
      {[[40, 34], [70, 60]].map(([x, y], i) => (
        <g key={i}>
          <Moving how="ping" at={i}><circle cx={x} cy={y} r={6} fill="var(--card)" opacity={0.6} /></Moving>
          <circle cx={x} cy={y} r={5} fill="var(--card)" /><circle cx={x} cy={y} r={2} fill="var(--brand)" />
        </g>
      ))}
      <Moving how="rise" at={2}><Panel x={104} y={28} w={44} h={40} /><Photo x={109} y={33} w={18} h={18} tone={2} /><Line x={109} y={56} w={32} /><Line x={109} y={61} w={18} strong /></Moving>
    </>
  ),
  before_after: (
    <>
      <Photo x={12} y={12} w={136} h={72} tone={2} r={5} />
      <Moving how="wipe"><rect x={12} y={12} width={68} height={72} fill="var(--card)" /><rect x={12} y={12} width={68} height={72} fill="var(--ink)" opacity={0.2} /></Moving>
      <Moving how="handle"><rect x={79} y={12} width={2} height={72} fill="var(--card)" /><circle cx={80} cy={48} r={8} fill="var(--card)" stroke="var(--border)" /><path d="M78 45l-3 3l3 3M82 45l3 3l-3 3" fill="none" stroke="var(--ink)" strokeWidth={1.5} /></Moving>
    </>
  ),
  image_text: (
    <>
      <Moving how="rise"><Photo x={12} y={14} w={64} h={68} tone={1} r={5} /></Moving>
      <Moving how="rise" at={1}><Line x={88} y={26} w={50} h={5} strong />{[38, 45, 52].map((y, i) => <Line key={y} x={88} y={y} w={i === 2 ? 36 : 56} />)}<Pill x={88} y={64} /></Moving>
    </>
  ),
  story_steps: (
    <>
      <Moving how="rise"><Photo x={12} y={12} w={60} h={72} tone={1} r={5} /></Moving>
      {each(3, (i) => <><circle cx={88} cy={22 + i * 26} r={5} fill="var(--brand)" opacity={i ? 0.35 : 1} /><Line x={99} y={18 + i * 26} w={40} strong={i === 0} /><Line x={99} y={25 + i * 26} w={48} /></>)}
    </>
  ),
  scrolling_words: (
    <Moving how="slide">
      {[0, 150].map((x) => <text key={x} x={x + 8} y={60} fontSize={34} fontWeight={800} textLength={138} fill="var(--ink)">Woven ✦</text>)}
    </Moving>
  ),
  rich_text: <>{each(5, (i) => (i === 0 ? <Line x={48} y={20} w={64} h={6} strong /> : <Line x={i === 4 ? 44 : 24} y={26 + i * 11} w={i === 4 ? 72 : 112} />))}</>,
  testimonials: (
    <>
      <Title />
      {each(3, (i) => (
        <>
          <Panel x={12 + i * 47} y={26} w={42} h={56} />
          {[0, 1, 2, 3, 4].map((star) => <circle key={star} cx={20 + i * 47 + star * 6} cy={36} r={2} fill="#f59e0b" />)}
          {[45, 52, 59].map((y) => <Line key={y} x={18 + i * 47} y={y} w={y === 59 ? 18 : 30} />)}<Line x={18 + i * 47} y={71} w={20} strong />
        </>
      ))}
    </>
  ),
  trust_badges: <>{each(3, (i) => <><circle cx={33 + i * 47} cy={36} r={12} fill="var(--brand)" opacity={0.2} /><path d={`M${28 + i * 47} 36l4 4l7-8`} fill="none" stroke="var(--brand)" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" /><Line x={17 + i * 47} y={58} w={32} strong /><Line x={20 + i * 47} y={66} w={26} /></>)}</>,
  faq: (
    <>
      {each(3, (i) => (
        <>
          <Panel x={14} y={i ? 32 + i * 20 : 12} w={132} h={i ? 16 : 34} />
          <Line x={22} y={i ? 38.5 + i * 20 : 19} w={[70, 56, 80][i]} strong />
          <path d={i ? `M133 ${40 + i * 20}h6M136 ${37 + i * 20}v6` : "M133 20.5h6"} stroke="var(--ink)" strokeWidth={1.5} />
          {i ? null : <><Line x={22} y={29} w={104} /><Line x={22} y={36} w={76} /></>}
        </>
      ))}
    </>
  ),
  contact_details: <><Title />{each(3, (i) => <><circle cx={24} cy={34 + i * 20} r={7} fill="var(--brand)" opacity={0.25 + i * 0.15} /><Line x={38} y={29 + i * 20} w={34} strong /><Line x={38} y={36 + i * 20} w={[74, 92, 60][i]} /></>)}</>,
  promo_banner: (
    <>
      <rect x={10} y={22} width={140} height={52} rx={6} fill="var(--brand)" />
      <Moving how="rise"><Line x={22} y={36} w={68} h={6} light /></Moving>
      <Moving how="rise" at={1}><Line x={22} y={50} w={48} light /></Moving>
      <Moving how="rise" at={2}><Pill x={108} y={42} w={32} h={12} light /></Moving>
    </>
  ),
  countdown: (
    <>
      <rect x={10} y={14} width={140} height={68} rx={6} fill="var(--ink)" opacity={0.88} />
      <Line x={52} y={24} w={56} h={4} light />
      {each(4, (i) => <><rect x={24 + i * 29} y={36} width={24} height={24} rx={4} fill="var(--card)" opacity={0.95} /><text x={36 + i * 29} y={53} fontSize={13} fontWeight={700} textAnchor="middle" fill="var(--ink)">{["02", "14", "36", "09"][i]}</text></>)}
      <Pill x={62} y={67} w={36} />
    </>
  ),
};

export const SectionPicture = ({ name }: { name: string }) => <svg viewBox="0 0 160 96" className={styles.picture}>{SECTION_PICTURES[name]}</svg>;
