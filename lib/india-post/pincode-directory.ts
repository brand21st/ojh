export type IndiaPostDirectoryOffice = {
  name: string;
  city: string;
  state: string;
  officeId?: string;
  deliveryOfficeFlag?: boolean;
};

export type PincodeLookupStatus = "verified" | "invalid" | "unavailable";

export type IndiaPostDirectoryLookup = {
  pincode: string;
  offices: IndiaPostDirectoryOffice[];
  status: PincodeLookupStatus;
};

export type DirectoryOfficeSearchRow = {
  office_id?: string | number | null;
  office_name?: string | null;
  name?: string | null;
  city_name?: string | null;
  city?: string | null;
  state_name?: string | null;
  state?: string | null;
  delivery_office_flag?: boolean | null;
};

export type DirectoryOfficeSearch = (pincode: string) => Promise<DirectoryOfficeSearchRow[]>;

const DIRECTORY_URL = "https://api.postalpincode.in/pincode/";
const LOOKUP_TIMEOUT_MS = 8_000;

type PostalOffice = {
  Name?: string;
  District?: string;
  Block?: string;
  Division?: string;
  State?: string;
};

type PostalPincodeResponse = Array<{
  Status?: string;
  PostOffice?: PostalOffice[] | null;
}>;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function officeFromPostal(row: PostalOffice): IndiaPostDirectoryOffice | null {
  const name = text(row.Name);
  const city = text(row.District) || text(row.Block) || text(row.Division) || name;
  const state = text(row.State);
  if (!name && !city) return null;
  return { name: name || city, city, state };
}

function uniqueOffices(offices: IndiaPostDirectoryOffice[]) {
  const seen = new Set<string>();
  const unique: IndiaPostDirectoryOffice[] = [];
  for (const office of offices) {
    const key = `${office.name}|${office.city}|${office.state}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(office);
  }
  return unique;
}

export function indiaPostDirectoryOfficesFromResponse(json: unknown): IndiaPostDirectoryOffice[] {
  const payload = Array.isArray(json) ? (json as PostalPincodeResponse)[0] : null;
  if (!payload || payload.Status !== "Success" || !Array.isArray(payload.PostOffice)) return [];
  const offices: IndiaPostDirectoryOffice[] = [];
  for (const row of payload.PostOffice) {
    const office = officeFromPostal(row ?? {});
    if (office) offices.push(office);
  }
  return uniqueOffices(offices);
}

export function indiaPostDirectoryOfficesFromProvider(rows: DirectoryOfficeSearchRow[]): IndiaPostDirectoryOffice[] {
  const offices: IndiaPostDirectoryOffice[] = [];
  for (const row of rows) {
    const name = text(row.office_name) || text(row.name);
    const city = text(row.city_name) || text(row.city) || name;
    const state = text(row.state_name) || text(row.state);
    if (!name && !city) continue;
    const officeId = String(row.office_id ?? "").replace(/\D/g, "").slice(0, 8);
    offices.push({
      name: name || city,
      city,
      state,
      ...(officeId ? { officeId } : {}),
      ...(row.delivery_office_flag != null ? { deliveryOfficeFlag: Boolean(row.delivery_office_flag) } : {}),
    });
  }
  return uniqueOffices(offices);
}

function primaryAnsweredEmpty(json: unknown) {
  const payload = Array.isArray(json) ? (json as PostalPincodeResponse)[0] : null;
  if (!payload) return false;
  const status = String(payload.Status ?? "");
  return status === "Error" || status === "Success";
}

async function fetchDirectoryJson(url: string, fetchImpl: typeof fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      cache: "no-store",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    const json = await response.json().catch(() => null);
    if (!response.ok) return { ok: false as const, json: null };
    return { ok: true as const, json };
  } catch {
    return { ok: false as const, json: null };
  } finally {
    clearTimeout(timer);
  }
}

async function fallbackOffices(pincode: string, searchPostOffices?: DirectoryOfficeSearch) {
  if (!searchPostOffices) return { ran: false as const, offices: [] as IndiaPostDirectoryOffice[] };
  try {
    const rows = await searchPostOffices(pincode);
    return { ran: true as const, offices: indiaPostDirectoryOfficesFromProvider(rows ?? []) };
  } catch {
    return { ran: true as const, failed: true as const, offices: [] as IndiaPostDirectoryOffice[] };
  }
}

export async function lookupIndiaPostPincodeDirectory(
  rawPincode: string,
  options: { fetchImpl?: typeof fetch; searchPostOffices?: DirectoryOfficeSearch } = {}
): Promise<IndiaPostDirectoryLookup> {
  const pincode = rawPincode.replace(/\D/g, "").slice(0, 6);
  if (!/^[1-9][0-9]{5}$/.test(pincode)) {
    return { pincode, offices: [], status: "invalid" };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const primary = await fetchDirectoryJson(`${DIRECTORY_URL}${pincode}`, fetchImpl);
  const primaryOffices = indiaPostDirectoryOfficesFromResponse(primary.json);
  if (primaryOffices.length) {
    return { pincode, offices: primaryOffices, status: "verified" };
  }

  const fallback = await fallbackOffices(pincode, options.searchPostOffices);
  if (fallback.offices.length) {
    return { pincode, offices: fallback.offices, status: "verified" };
  }
  if (fallback.failed) {
    return { pincode, offices: [], status: "unavailable" };
  }
  if (primary.ok && primaryAnsweredEmpty(primary.json)) {
    return { pincode, offices: [], status: "invalid" };
  }
  if (!fallback.ran) {
    return { pincode, offices: [], status: "unavailable" };
  }
  return { pincode, offices: [], status: "invalid" };
}

/**
 * States listed for this PIN, an empty list when the directory says it does not exist,
 * or null when the directory did not answer.
 */
export async function lookupPincodeStates(pincode: string, fetchImpl: typeof fetch = fetch) {
  const result = await lookupIndiaPostPincodeDirectory(pincode, { fetchImpl });
  if (result.status === "unavailable") return null;
  if (result.status === "invalid") return [];
  const states = [...new Set(result.offices.map((office) => office.state).filter(Boolean))];
  return states.length ? states : [];
}

/** Like lookupIndiaPostPincodeDirectory, but also says whether any directory answered. */
export async function lookupPincodeWithAvailability(rawPincode: string, fetchImpl: typeof fetch = fetch) {
  const result = await lookupIndiaPostPincodeDirectory(rawPincode, { fetchImpl });
  return { pincode: result.pincode, offices: result.offices, answered: result.status !== "unavailable" };
}
