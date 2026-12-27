/** Writes the sample file offered in the bulk booking guide. Run: npx tsx scripts/build-bulk-booking-sample.mts */
import { mkdirSync, writeFileSync } from "node:fs";
import { ARTICLE_DETAILS_HEADERS, articleDetailsWorkbook } from "@/modules/india-post/article-details-sheet";
import type { SheetCell } from "@/lib/xlsx/write";

type Row = Partial<Record<(typeof ARTICLE_DETAILS_HEADERS)[number], SheetCell>>;

const shared: Row = {
  REG: false,
  OTP: false,
  ACK: false,
  "PRIORITY FLAG": false,
  "ALT ADDRESS FLAG": false,
  "SHAPE OF ARTICLE": "NROL",
  "INSTRUCTION RTS": "RTS",
  "SENDER MOBILE NO": 9876543210,
  "SENDER NAME": "Sample Store",
  "SENDER CITY": "Kottayam",
  "SENDER STATE/UT": "Kerala",
  "SENDER PINCODE": 686001,
  "SENDER ADD LINE 1": "Sample Building, Main Road",
};

const rows: Row[] = [
  {
    ...shared,
    "SERIAL NUMBER": 1,
    "BARCODE NO": "EA000000014IN",
    "PHYSICAL WEIGHT": 500,
    "RECEIVER NAME": "Sample Buyer One",
    "RECEIVER ADD LINE 1": "12 MG Road",
    "RECEIVER CITY": "Bengaluru",
    "RECEIVER STATE/UT": "Karnataka",
    "RECEIVER PINCODE": 560001,
    "RECEIVER MOBILE NO": 9876543211,
    "DECLARED VALUE": 799,
    "LENGTH ": 20,
    "BREADTH/DIAMETER": 15,
    HEIGHT: 5,
    "BULK REFERENCE": "SAMPLE-1001",
  },
  {
    ...shared,
    "SERIAL NUMBER": 2,
    "BARCODE NO": "EA000000028IN",
    "PHYSICAL WEIGHT": 1500,
    "RECEIVER NAME": "Sample Buyer Two",
    "RECEIVER ADD LINE 1": "4 Anna Salai",
    "RECEIVER CITY": "Chennai",
    "RECEIVER STATE/UT": "Tamil Nadu",
    "RECEIVER PINCODE": 600002,
    "RECEIVER MOBILE NO": 9876543212,
    "CODR/COD": "cod",
    "VALUE FOR CODR/COD": 1199,
    "DECLARED VALUE": 1199,
    "LENGTH ": 30,
    "BREADTH/DIAMETER": 20,
    HEIGHT: 10,
    "BULK REFERENCE": "SAMPLE-1002",
  },
];

mkdirSync("public/downloads", { recursive: true });
writeFileSync(
  "public/downloads/india-post-bulk-booking-sample.xlsx",
  await articleDetailsWorkbook(rows.map((row) => ARTICLE_DETAILS_HEADERS.map((header) => row[header] ?? null)))
);
