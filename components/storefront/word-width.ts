/**
 * How wide the widest word of a title can get, in em, without a browser to measure it.
 *
 * The widths are the largest a letter has in any of the store's heading fonts (STORE_FONTS, as bold as a hero sets them).
 * Those have Latin letters only: other scripts come from the shopper's device, and were measured in Noto Sans and Nirmala UI, both bold.
 */

/** Letters, once taken apart (NFD), that differ from the others of their script. */
const WIDTHS = new Map(
  ([
    [0, "\u0d4d\u0bcd\u0bc0\u0c4d\u0c46\u0c47\u0cbf\u0cc6"],
    [0.36, "ijlI.,:;'’‘\u0ccd"],
    [0.46, "frt1!()/|"],
    [0.53, "र"],
    [0.62, "cszeJFLE?-[]\""],
    [0.65, "\u0bc2\u0d43\u0d44\u0b47"],
    [0.7, "\u0d47\u0d02\u0d3e\u0c43"],
    [0.77, "डठमधथउचनघगयबषतपवटदहढएऐइई" + "મનહઇલચઘપષવયધતઢઠદટડફક" + "গমখযঘথষঢণনটইহবরধদচ"],
    [0.8, "\u0bc7\u0bbe\u0c02\u0cc4\u0c82"],
    [0.92, "w&\u0d46\u0d57\u0c42\u0cc2"],
    [0.83, "\\ß"],
    [0.98, "Mളർമരറഠഴഭഉദടഒ"],
    [1, "மழஃறபகதநஎஏஈடசர\u0bc6"],
    [1.05, "\u0c44"],
    [1.11, "mWæœÆŒĲ@%…—"],
    [1.18, "ॐआऑऒओऔਆঞজঅফ\u0bd7"],
    [1.35, "আઆઑઓઔఊఘమఞహఌఈಮಉಞಈ\u0bc8"],
    [1.6, "ఝయಝಯಋഏഷഎഹസഡഫൽൡൟஷஆஸனஞ"],
    [1.83, "ൺഊഞഅഘണബഛഢഓఋౡಊணஹஊ\u0d48"],
    [2.05, "ഈഝആഔౠೠ"],
    [2.46, "ഐ"],
  ] as Array<[number, string]>).flatMap(([width, letters]) => [...letters].map((letter) => [letter, width] as const)),
);

/** For the rest, the first that matches. */
const OTHERS: Array<[RegExp, number]> = [
  [/(?=\p{M})[\u0b80-\u0d7f]/u, 0.56],
  // An accent can make its letter a little wider, and a hook or horn stands beside it.
  [/[\u0300-\u036f]/, 0.16],
  [/[\p{Mn}\p{Me}\p{Cf}]/u, 0],
  [/\p{Mc}/u, 0.5],
  [/[\u0d00-\u0d7f]/, 1.35],
  [/[\u0b80-\u0bff]/, 1.25],
  [/[\u0c00-\u0cff]/, 1.11],
  [/[\u0900-\u0b7f]/, 1.03],
  // Rare letters, some of them two in one.
  [/[\u0180-\u024f]/, 1.5],
  [/(?=\p{Script=Latin})\p{Lu}/u, 0.8],
  [/[\p{Script=Latin}BPRSTZ0-9₹+–]/u, 0.7],
  [/\p{Extended_Pictographic}/u, 1.4],
];
const ANY_OTHER = 1.11;

const widthOf = (letter: string) => WIDTHS.get(letter) ?? OTHERS.find(([letters]) => letters.test(letter))?.[1] ?? ANY_OTHER;

export function widestWord(title: string): number {
  const words = title.normalize("NFD").split(/\s+/).map((word) => [...word].reduce((total, letter) => total + widthOf(letter), 0));
  return Math.max(...words.map((width) => Math.round(width * 100) / 100)) || 1;
}
