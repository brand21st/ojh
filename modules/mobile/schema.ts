import { z } from "zod";

const minuteOfDay = z.number().int().min(0).max(1439);

export const registerDeviceSchema = z
  .object({
    deviceId: z.uuid(),
    platform: z.enum(["android", "ios"]),
    pushToken: z.string().trim().min(20).max(4096).nullish(),
    sound: z.boolean().default(true),
    vibrate: z.boolean().default(true),
    quietFrom: minuteOfDay.nullish(),
    quietTo: minuteOfDay.nullish(),
    appVersion: z.string().trim().max(40).nullish(),
  })
  .refine((value) => (value.quietFrom == null) === (value.quietTo == null), {
    message: "Choose both a start and an end for quiet hours.",
  });

export type RegisterDeviceInput = z.infer<typeof registerDeviceSchema>;
