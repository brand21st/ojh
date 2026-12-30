import { describe, expect, it, vi } from "vitest";
import { lookupIndiaPostPincodeDirectory } from "./pincode-directory";

const sample = [
  {
    Status: "Success",
    PostOffice: [
      {
        Name: "Bangalore G.P.O.",
        District: "Bengaluru",
        State: "Karnataka",
        Block: "Bangalore North",
      },
      {
        Name: "Bangalore G.P.O.",
        District: "Bengaluru",
        State: "Karnataka",
      },
    ],
  },
];

describe("lookupIndiaPostPincodeDirectory", () => {
  it("calls the postal PIN directory for a 6-digit PIN", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => sample,
    });
    const result = await lookupIndiaPostPincodeDirectory("560001", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.postalpincode.in/pincode/560001",
      expect.objectContaining({ cache: "no-store", headers: { Accept: "application/json" } })
    );
    expect(result).toEqual({
      pincode: "560001",
      status: "verified",
      offices: [{ name: "Bangalore G.P.O.", city: "Bengaluru", state: "Karnataka" }],
    });
  });

  it("does not call the directory for an incomplete PIN", async () => {
    const fetchImpl = vi.fn();
    const result = await lookupIndiaPostPincodeDirectory("56001", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result).toEqual({ pincode: "56001", offices: [], status: "invalid" });
  });

  it("falls back to India Post pincode-search when postalpincode.in has no records", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ Message: "No records found", Status: "Error", PostOffice: null }],
    });
    const searchPostOffices = vi.fn().mockResolvedValue([
      { office_name: "Modakkallur", city_name: "Kozhikode", state_name: "Kerala" },
      { office_name: "Ulliyeri", city_name: "Kozhikode", state_name: "Kerala" },
    ]);

    const result = await lookupIndiaPostPincodeDirectory("673323", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      searchPostOffices,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.postalpincode.in/pincode/673323",
      expect.objectContaining({ cache: "no-store" })
    );
    expect(searchPostOffices).toHaveBeenCalledWith("673323");
    expect(result).toEqual({
      pincode: "673323",
      status: "verified",
      offices: [
        { name: "Modakkallur", city: "Kozhikode", state: "Kerala" },
        { name: "Ulliyeri", city: "Kozhikode", state: "Kerala" },
      ],
    });
  });

  it("uses India Post pincode-search when postalpincode.in rejects the request", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("fetch failed"));
    const searchPostOffices = vi.fn().mockResolvedValue([
      { office_name: "New Delhi GPO", city_name: "New Delhi", state_name: "Delhi" },
    ]);

    const result = await lookupIndiaPostPincodeDirectory("110001", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      searchPostOffices,
    });

    expect(searchPostOffices).toHaveBeenCalledWith("110001");
    expect(result).toEqual({
      pincode: "110001",
      status: "verified",
      offices: [{ name: "New Delhi GPO", city: "New Delhi", state: "Delhi" }],
    });
  });

  it("marks a PIN invalid when both sources return no offices", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ Message: "No records found", Status: "Error", PostOffice: null }],
    });
    const searchPostOffices = vi.fn().mockResolvedValue([]);
    const result = await lookupIndiaPostPincodeDirectory("999999", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      searchPostOffices,
    });
    expect(result).toEqual({ pincode: "999999", offices: [], status: "invalid" });
  });

  it("marks lookup unavailable when postalpincode.in fails and India Post is not available", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("fetch failed"));
    const result = await lookupIndiaPostPincodeDirectory("110001", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toEqual({ pincode: "110001", offices: [], status: "unavailable" });
  });

  it("marks lookup unavailable when India Post fallback throws after a primary miss", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("fetch failed"));
    const searchPostOffices = vi.fn().mockRejectedValue(new Error("timeout"));
    const result = await lookupIndiaPostPincodeDirectory("110001", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      searchPostOffices,
    });
    expect(result.status).toBe("unavailable");
  });
});
