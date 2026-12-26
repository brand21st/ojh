/** Short codes and old spellings that stores and the post office directory send, by plain name. */
const SAME_STATE: Record<string, string> = {
  ap: "andhra pradesh",
  ar: "arunachal pradesh",
  as: "assam",
  br: "bihar",
  cg: "chhattisgarh",
  ct: "chhattisgarh",
  chattisgarh: "chhattisgarh",
  ga: "goa",
  gj: "gujarat",
  hr: "haryana",
  hp: "himachal pradesh",
  jh: "jharkhand",
  ka: "karnataka",
  kl: "kerala",
  mp: "madhya pradesh",
  mh: "maharashtra",
  mn: "manipur",
  ml: "meghalaya",
  mz: "mizoram",
  nl: "nagaland",
  od: "odisha",
  or: "odisha",
  orissa: "odisha",
  pb: "punjab",
  rj: "rajasthan",
  sk: "sikkim",
  tn: "tamil nadu",
  tamilnadu: "tamil nadu",
  tr: "tripura",
  up: "uttar pradesh",
  uk: "uttarakhand",
  ut: "uttarakhand",
  uttaranchal: "uttarakhand",
  wb: "west bengal",
  an: "andaman and nicobar islands",
  "andaman and nicobar": "andaman and nicobar islands",
  ch: "chandigarh",
  dl: "delhi",
  "new delhi": "delhi",
  "nct of delhi": "delhi",
  ld: "lakshadweep",
  py: "puducherry",
  pondicherry: "puducherry",
  // Split or merged since many addresses and directory rows were written, so either name is right.
  ts: "andhra pradesh",
  tg: "andhra pradesh",
  telangana: "andhra pradesh",
  jk: "jammu and kashmir",
  la: "jammu and kashmir",
  ladakh: "jammu and kashmir",
  dn: "dadra and nagar haveli and daman and diu",
  dd: "dadra and nagar haveli and daman and diu",
  dh: "dadra and nagar haveli and daman and diu",
  "dadra and nagar haveli": "dadra and nagar haveli and daman and diu",
  "daman and diu": "dadra and nagar haveli and daman and diu",
};

const KNOWN = new Set(Object.values(SAME_STATE));

/** One key per state, or null when the text is not a state we recognise. */
export function indianStateKey(value?: string | null) {
  const text = String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const key = SAME_STATE[text] ?? text;
  return KNOWN.has(key) ? key : null;
}
