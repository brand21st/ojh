/** The words of a campaign DM. The browser shows them too: keep this free of server imports. */
const encoder = new TextEncoder();
/** As UTF-8, which is how Instagram counts. */
const bytes = (text: string) => encoder.encode(text).length;

// ---------------------------------------------------------------- length

/** Shortens to `max` bytes at the end of a sentence, else a word, else a whole letter. */
export function fitBytes(text: string, max = 1000): string {
  if (bytes(text) <= max) return text;
  let kept = "";
  let size = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    size += bytes(segment);
    if (size > max) break;
    kept += segment;
  }
  const next = text.slice(kept.length);
  let sentence = 0;
  // The dot in "Rs. 1499" does not end a sentence.
  for (const match of `${kept}${next.slice(0, 1)}`.matchAll(/(?<!(?:^|[^\p{L}])(?:rs|no|रु|രൂ))[.!?।](?=\s)|\n/giu)) {
    sentence = match.index + (match[0] === "\n" ? 0 : 1);
  }
  if (sentence >= kept.length / 2) return kept.slice(0, sentence).trimEnd();
  if (/^\s/.test(next)) return kept.trimEnd();
  const space = kept.search(/\s\S*$/);
  // Without any space, half a number at the end would read as another price.
  if (space > 0) return kept.slice(0, space).replace(/(?:\s(?:rs\.?|inr|रु\.?|₹))?\s*$/i, "");
  return kept.replace(/(?<![\d,.])[\d,.]+$/, "") || kept;
}

// ---------------------------------------------------------------- the message

const MAX_BYTES = 1000;
/** A name keeps this much, about 10 Malayalam letters, before the seller's message is shortened. */
const MIN_NAME_BYTES = 40;
const cut = (text: string, max: number) => (bytes(text) <= max ? text : `${fitBytes(text, max - bytes("…")).trimEnd()}…`);

/** At most 1000 bytes. Names are shortened first, then the message. Prices and links are always whole. */
export function campaignText(input: { message: string; products: Array<{ name: string; price: string; url: string }> }): string {
  const products = input.products.map((product) => ({ ...product, name: product.name.replace(/\s+/g, " ").trim() }));
  const write = (message: string, names: string[]) =>
    [message, ...products.map(({ price, url }, index) => `${names[index]} - ${price}\n${url}`)].join("\n\n");
  const room = MAX_BYTES - bytes(write("", products.map(() => "")));
  let left = Math.max(room - bytes(input.message), MIN_NAME_BYTES * products.length);
  const names = products.map(({ name }, index) => {
    const short = cut(name, Math.floor(left / (products.length - index)));
    left -= bytes(short);
    return short;
  });
  return write(cut(input.message, room - bytes(names.join(""))), names);
}
