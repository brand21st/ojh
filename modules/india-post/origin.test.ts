import { describe, expect, it } from "vitest";
import { indiaPostBookingOfficeId, resolveIndiaPostOrigin } from "@/modules/india-post/origin";

describe("indiaPostBookingOfficeId", () => {
  it("uses the drop-off office for DROPOFF bookings", () => {
    expect(
      indiaPostBookingOfficeId(
        "DROPOFF",
        { pickup_dropoff_office_id: "22660454", pickup_office_id: "21360043" },
        null
      )
    ).toBe("22660454");
  });

  it("uses the pickup office for PICKUP bookings", () => {
    expect(
      indiaPostBookingOfficeId(
        "PICKUP",
        { pickup_dropoff_office_id: "22660454", pickup_office_id: "21360043" },
        null
      )
    ).toBe("21360043");
  });

  it("falls back to the drop-off office when pickup office is not saved", () => {
    expect(
      indiaPostBookingOfficeId("PICKUP", { pickup_dropoff_office_id: "22660454" }, null)
    ).toBe("22660454");
  });
});

describe("resolveIndiaPostOrigin", () => {
  it("still resolves when the receiver PIN lookup is down", async () => {
    const origin = await resolveIndiaPostOrigin(
      {
        async searchPostOffices(pin: string) {
          if (pin !== "683565") throw new Error("PIN search is down");
          return [
            { office_id: "21260001", office_name: "Sender SO", pincode: "683565", city_name: "Ernakulam", state_name: "Kerala", delivery_office_flag: true },
          ];
        },
      },
      { pickup_dropoff_office_id: "21260001" },
      { pincode: "683565", city: "Ernakulam", state: "Kerala" },
      "560097"
    );
    expect(origin).toMatchObject({ officeId: "21260001", pincode: "683565" });
    expect(origin.deliveryOfficeName).toBeUndefined();
  });

  it("keeps the booking office pin and uses dest offices for delivery name", async () => {
    const origin = await resolveIndiaPostOrigin(
      {
        async searchPostOffices(pin: string) {
          if (pin === "682311") {
            return [
              {
                office_id: "22660454",
                office_name: "Kolenchery SO",
                pincode: "682311",
                city_name: "Ernakulam",
                state_name: "Kerala",
              },
            ];
          }
          return [
            {
              office_id: "1",
              office_name: "Aluva HO",
              pincode: "683565",
              office_type_code: "HO",
            },
          ];
        },
      },
      { pickup_dropoff_office_id: "22660454" },
      { pincode: "682311", city: "Ernakulam", state: "Kerala" },
      "683565"
    );
    expect(origin.pincode).toBe("682311");
    expect(origin.name).toBe("Kolenchery SO");
    expect(origin.deliveryOfficeName).toBe("Aluva HO");
    expect(origin.officeId).toBe("22660454");
  });

  it("uses the configured pickup office pin for PICKUP origin", async () => {
    const origin = await resolveIndiaPostOrigin(
      {
        async searchPostOffices(pin: string) {
          if (pin === "570001") {
            return [
              {
                office_id: "21360043",
                office_name: "Mysuru H.O",
                pincode: "570001",
                city_name: "MYSURU",
                state_name: "Karnataka",
              },
            ];
          }
          return [];
        },
      },
      {
        pickup_dropoff_office_id: "22660454",
        pickup_office_id: "21360043",
        pickup_office_pincode: "570001",
      },
      { pincode: "682311" },
      "626003",
      "PICKUP"
    );
    expect(origin.officeId).toBe("21360043");
    expect(origin.pincode).toBe("570001");
    expect(origin.name).toBe("Mysuru H.O");
  });

  it("uses the saved drop-off office pin when the warehouse address pin is empty", async () => {
    const origin = await resolveIndiaPostOrigin(
      {
        async searchPostOffices(pin: string) {
          if (pin === "682311") {
            return [
              {
                office_id: "22660454",
                office_name: "Kolenchery SO",
                pincode: "682311",
                city_name: "Ernakulam",
                state_name: "Kerala",
              },
            ];
          }
          return [];
        },
      },
      { pickup_dropoff_office_id: "22660454", pickup_dropoff_office_pincode: "682311" },
      { pincode: "" },
      "683565"
    );
    expect(origin.pincode).toBe("682311");
    expect(origin.officeId).toBe("22660454");
  });

  it("falls back to the pickup office pin for DROPOFF when drop-off pin is not stored yet", async () => {
    const origin = await resolveIndiaPostOrigin(
      {
        async searchPostOffices(pin: string) {
          if (pin === "682311") {
            return [
              {
                office_id: "22660454",
                office_name: "Kolenchery SO",
                pincode: "682311",
              },
            ];
          }
          return [];
        },
      },
      { pickup_dropoff_office_id: "22660454", pickup_office_pincode: "682311" },
      null,
      "683565"
    );
    expect(origin.pincode).toBe("682311");
  });

  it("throws the exact missing drop-off office error", async () => {
    await expect(
      resolveIndiaPostOrigin({ async searchPostOffices() { return []; } }, {}, null, "683565")
    ).rejects.toThrow("Dropoff Officeid is required when pickup_or_dropoff is DROPOFF");
  });

  it("throws the exact missing office-for-pin error", async () => {
    await expect(
      resolveIndiaPostOrigin(
        { async searchPostOffices() { return []; } },
        { pickup_dropoff_office_id: "22660454" },
        { pincode: "682311" },
        "683565"
      )
    ).rejects.toThrow("India Post pincode-search for 682311 did not return office 22660454");
  });
});
