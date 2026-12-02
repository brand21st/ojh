export const ADMIN_ACCOUNT_PAGE_SIZE = 25;
export const ADMIN_ACCOUNT_PAGE_SIZE_MAX = 100;
export const ADMIN_ACCOUNT_STATUSES = ["ACTIVE", "BLOCKED", "SUSPENDED", "HOLD", "DISABLED"] as const;
export const ADMIN_ACCOUNT_SORTS = ["created", "workspace", "active", "trial"] as const;
export const ADMIN_ACCOUNT_SORT_DIRS = ["asc", "desc"] as const;

export type AdminAccountTab = "workspaces" | "signups" | "abandoned";
export type AdminAccountStatus = (typeof ADMIN_ACCOUNT_STATUSES)[number];
export type AdminAccountSort = (typeof ADMIN_ACCOUNT_SORTS)[number];
export type AdminAccountSortDir = (typeof ADMIN_ACCOUNT_SORT_DIRS)[number];

export type AccountListOrder = {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
};

export function parseAdminAccountSort(raw: string | null): AdminAccountSort {
  const value = (raw ?? "").toLowerCase();
  return (ADMIN_ACCOUNT_SORTS as readonly string[]).includes(value) ? (value as AdminAccountSort) : "created";
}

export function defaultAdminAccountSortDir(sort: AdminAccountSort): AdminAccountSortDir {
  return sort === "workspace" ? "asc" : "desc";
}

export function parseAdminAccountSortDir(raw: string | null, sort: AdminAccountSort): AdminAccountSortDir {
  const value = (raw ?? "").toLowerCase();
  return value === "asc" || value === "desc" ? value : defaultAdminAccountSortDir(sort);
}

function applySortDir(specs: AccountListOrder[], dir: AdminAccountSortDir, defaultDir: AdminAccountSortDir): AccountListOrder[] {
  if (dir === defaultDir) return specs;
  return specs.map((spec) => ({
    ...spec,
    ascending: !spec.ascending,
    nullsFirst: spec.nullsFirst === undefined ? undefined : !spec.nullsFirst,
  }));
}

export function workspaceListOrder(sort: AdminAccountSort, dir: AdminAccountSortDir = defaultAdminAccountSortDir(sort)): AccountListOrder[] {
  if (sort === "workspace") {
    return applySortDir(
      [
        { column: "name", ascending: true },
        { column: "organization_id", ascending: true },
      ],
      dir,
      "asc"
    );
  }
  if (sort === "active") {
    return applySortDir(
      [
        { column: "last_active_at", ascending: false, nullsFirst: false },
        { column: "organization_id", ascending: false },
      ],
      dir,
      "desc"
    );
  }
  if (sort === "trial") {
    return applySortDir(
      [
        { column: "is_trial_expired", ascending: false, nullsFirst: false },
        { column: "trial_end", ascending: true, nullsFirst: false },
        { column: "organization_id", ascending: false },
      ],
      dir,
      "desc"
    );
  }
  return applySortDir(
    [
      { column: "created_at", ascending: false },
      { column: "organization_id", ascending: false },
    ],
    dir,
    "desc"
  );
}

export function signupListOrder(sort: AdminAccountSort, dir: AdminAccountSortDir = defaultAdminAccountSortDir(sort)): AccountListOrder[] {
  if (sort === "active") {
    return applySortDir(
      [
        { column: "last_active_at", ascending: false, nullsFirst: false },
        { column: "id", ascending: false },
      ],
      dir,
      "desc"
    );
  }
  if (sort === "workspace") {
    return applySortDir(
      [
        { column: "active_organization_id", ascending: true, nullsFirst: false },
        { column: "created_at", ascending: false },
      ],
      dir,
      "asc"
    );
  }
  return applySortDir(
    [
      { column: "created_at", ascending: false },
      { column: "id", ascending: false },
    ],
    dir,
    "desc"
  );
}

export function abandonedListOrder(sort: AdminAccountSort, dir: AdminAccountSortDir = defaultAdminAccountSortDir(sort)): AccountListOrder[] {
  if (sort === "active") {
    return applySortDir(
      [
        { column: "created_at", ascending: false },
        { column: "id", ascending: false },
      ],
      dir,
      "desc"
    );
  }
  if (sort === "workspace") {
    return applySortDir(
      [
        { column: "full_name", ascending: true, nullsFirst: false },
        { column: "id", ascending: false },
      ],
      dir,
      "asc"
    );
  }
  return applySortDir(
    [
      { column: "created_at", ascending: false },
      { column: "id", ascending: false },
    ],
    dir,
    "desc"
  );
}

export function parseAdminAccountListParams(search: {
  get(name: string): string | null;
}) {
  const rawTab = search.get("tab");
  const tab = rawTab === "signups" ? "signups" : rawTab === "abandoned" ? "abandoned" : "workspaces";
  const rawPage = Number(search.get("page") ?? 1);
  const rawSize = Number(search.get("pageSize") ?? ADMIN_ACCOUNT_PAGE_SIZE);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const pageSize = Number.isFinite(rawSize)
    ? Math.min(ADMIN_ACCOUNT_PAGE_SIZE_MAX, Math.max(10, Math.floor(rawSize)))
    : ADMIN_ACCOUNT_PAGE_SIZE;
  const statusRaw = (search.get("status") ?? "").toUpperCase();
  const status = ADMIN_ACCOUNT_STATUSES.includes(statusRaw as AdminAccountStatus)
    ? (statusRaw as AdminAccountStatus)
    : "";
  const sort = parseAdminAccountSort(search.get("sort"));
  return {
    tab: tab as AdminAccountTab,
    page,
    pageSize,
    status,
    sort,
    dir: parseAdminAccountSortDir(search.get("dir"), sort),
  };
}

export function listPageRange(page: number, pageSize: number, total: number) {
  const pageCount = Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const from = (safePage - 1) * pageSize;
  const to = from + pageSize - 1;
  return { page: safePage, pageCount, from, to, total };
}
