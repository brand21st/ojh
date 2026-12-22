import { describe, expect, it } from "vitest";
import {
  abandonedListOrder,
  listPageRange,
  parseAdminAccountListParams,
  signupListOrder,
  workspaceListOrder,
} from "@/lib/admin/account-list";

describe("parseAdminAccountListParams", () => {
  it("defaults to workspaces page 1 with 25 rows", () => {
    expect(parseAdminAccountListParams(new URLSearchParams())).toEqual({
      tab: "workspaces",
      page: 1,
      pageSize: 25,
      status: "",
      sort: "created",
      dir: "desc",
    });
  });

  it("parses signup pagination and a valid status filter", () => {
    expect(
      parseAdminAccountListParams(
        new URLSearchParams("tab=signups&page=3&pageSize=50&status=hold")
      )
    ).toEqual({
      tab: "signups",
      page: 3,
      pageSize: 50,
      status: "HOLD",
      sort: "created",
      dir: "desc",
    });
  });

  it("parses the abandoned signups tab", () => {
    expect(parseAdminAccountListParams(new URLSearchParams("tab=abandoned&page=2"))).toEqual({
      tab: "abandoned",
      page: 2,
      pageSize: 25,
      status: "",
      sort: "created",
      dir: "desc",
    });
  });

  it("parses workspace, active, and trial sorts", () => {
    expect(parseAdminAccountListParams(new URLSearchParams("sort=workspace")).sort).toBe("workspace");
    expect(parseAdminAccountListParams(new URLSearchParams("sort=active")).sort).toBe("active");
    expect(parseAdminAccountListParams(new URLSearchParams("sort=trial")).sort).toBe("trial");
    expect(parseAdminAccountListParams(new URLSearchParams("sort=nope")).sort).toBe("created");
  });

  it("defaults dir from the sort and accepts an explicit reverse", () => {
    expect(parseAdminAccountListParams(new URLSearchParams("sort=workspace")).dir).toBe("asc");
    expect(parseAdminAccountListParams(new URLSearchParams("sort=created&dir=asc"))).toMatchObject({
      sort: "created",
      dir: "asc",
    });
  });
});

describe("list order specs", () => {
  it("puts expired trials first, then the soonest trial end", () => {
    expect(workspaceListOrder("trial")[0]).toEqual({
      column: "is_trial_expired",
      ascending: false,
      nullsFirst: false,
    });
    expect(workspaceListOrder("trial")[1]).toMatchObject({ column: "trial_end", ascending: true });
  });

  it("sorts signups with a workspace ahead of people who have none", () => {
    expect(signupListOrder("workspace")[0]).toMatchObject({
      column: "active_organization_id",
      nullsFirst: false,
    });
  });

  it("sorts abandoned rows by name when workspace sort is selected", () => {
    expect(abandonedListOrder("workspace")[0]).toMatchObject({ column: "full_name", ascending: true });
  });

  it("reverses created and active when dir is asc", () => {
    expect(signupListOrder("created", "asc")[0]).toMatchObject({ column: "created_at", ascending: true });
    expect(signupListOrder("active", "asc")[0]).toMatchObject({ column: "last_active_at", ascending: true });
    expect(workspaceListOrder("workspace", "desc")[0]).toMatchObject({ column: "name", ascending: false });
  });
});

describe("listPageRange", () => {
  it("clamps past the last page and reports the exact total window", () => {
    expect(listPageRange(9, 25, 50)).toEqual({
      page: 2,
      pageCount: 2,
      from: 25,
      to: 49,
      total: 50,
    });
  });
});
