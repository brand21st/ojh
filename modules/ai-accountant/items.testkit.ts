/**
 * Test-only: the inputs that itemKey() and the SQL function accounting_item_key must turn into the
 * same key. SQL trim() removes only plain spaces, so other white space stays in the key.
 */
export type ItemKeyCase = {
  name: string;
  line: { variantId: string | null; sku: string | null; title: string; variant: string | null };
  key: string;
};

const line = (title: string, variant: string | null = null, sku: string | null = null, variantId: string | null = null) => ({
  variantId,
  sku,
  title,
  variant,
});

export const ITEM_KEY_CASES: ItemKeyCase[] = [
  { name: "variant id wins", line: line("Blue Tee", "M", "TEE-M", " 4401 "), key: "v:4401" },
  { name: "SKU comes next", line: line("Blue Tee", "M", " Tee-M "), key: "s:tee-m" },
  { name: "empty SKU falls back to the name", line: line(" Blue Tee ", "M", "", ""), key: "t:blue tee|m" },
  { name: "blank SKU and variant id", line: line("BLUE TEE", " m ", "  ", "   "), key: "t:blue tee|m" },
  { name: "null variant", line: line("Blue Tee"), key: "t:blue tee|" },
  { name: "empty title", line: line(""), key: "t:|" },
  { name: "tab around the title", line: line("\tBlue Tee\t"), key: "t:\tblue tee\t|" },
  { name: "tab as the SKU", line: line("Blue Tee", null, "\t"), key: "s:\t" },
  { name: "new line after the SKU", line: line("Blue Tee", null, "TEE-M\n"), key: "s:tee-m\n" },
  { name: "non-breaking space around the title", line: line("\u00a0Blue Tee\u00a0", "\u00a0"), key: "t:\u00a0blue tee\u00a0|\u00a0" },
  { name: "accented title", line: line("CAFÉ Mug", "ÑANDÚ"), key: "t:café mug|ñandú" },
  { name: "Malayalam title", line: line("നീല TEE", "വലുത്"), key: "t:നീല tee|വലുത്" },
  // No word-final sigma or dotted capital I: the live database (ICU) lowers both as JavaScript does, PGlite does not.
  { name: "Greek title", line: line("ΣΟΔΟ"), key: "t:σοδο|" },
];
