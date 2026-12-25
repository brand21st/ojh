export type ServiceNotice =
  | { state: "down"; since: string }
  | { state: "recovered"; since: string; downSince: string };

export type ServiceStatusResponse = { indiaPost: ServiceNotice | null };
