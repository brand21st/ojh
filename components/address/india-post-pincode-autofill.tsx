"use client";

import { useEffect, useRef } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { PincodeLocationHint } from "@/components/address/pincode-location-hint";
import { api } from "@/lib/hooks/use-api";
import type { IndiaPostDirectoryLookup, PincodeLookupStatus } from "@/lib/india-post/pincode-directory";
import { listedIndianState } from "@/lib/indian-states";

const UNAVAILABLE_PIN_MESSAGE = "Could not verify this PIN. Try again.";

export function pincodeLocationFromLookup(lookup: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data?: Pick<IndiaPostDirectoryLookup, "offices" | "status"> | null;
}) {
  const status = lookup.data?.status;
  const unavailable = lookup.isError || status === "unavailable";
  return {
    loading: lookup.isPending,
    error: unavailable ? UNAVAILABLE_PIN_MESSAGE : null,
    offices: unavailable ? undefined : lookup.data?.offices,
  };
}

export function pincodeLookupBlocksAction(
  ready: boolean,
  lookup: Pick<UseQueryResult<Pick<IndiaPostDirectoryLookup, "status">>, "isPending" | "isFetching" | "isError" | "data">
) {
  if (!ready) return false;
  if (lookup.isPending || lookup.isFetching || lookup.isError) return true;
  return lookup.data?.status !== "verified";
}

export function useIndiaPostPincodeLookup(rawPincode: string) {
  const pincode = String(rawPincode ?? "").replace(/\D/g, "").slice(0, 6);
  const ready = /^[1-9][0-9]{5}$/.test(pincode);
  const lookup = useQuery({
    queryKey: ["india-post", "directory", pincode],
    queryFn: () =>
      api<IndiaPostDirectoryLookup>(`/api/v1/auth/pincode?pincode=${encodeURIComponent(pincode)}`),
    enabled: ready,
    staleTime: Infinity,
    gcTime: 30 * 60 * 1000,
    retry: false,
  });
  const office = lookup.data?.offices?.[0];
  const status: PincodeLookupStatus | undefined = lookup.data?.status;
  return {
    ready,
    pincode,
    lookup,
    office,
    status,
    verified: status === "verified",
    blocksAction: pincodeLookupBlocksAction(ready, lookup),
    city: office?.city.trim() ?? "",
    state: listedIndianState(office?.state ?? ""),
    hint: pincodeLocationFromLookup(lookup),
  };
}

export function IndiaPostPincodeAutofill({
  pincode,
  fillKey,
  onFill,
}: {
  pincode: string;
  fillKey?: string;
  onFill: (next: { city: string; state: string }) => void;
}) {
  const { ready, pincode: digits, city, state, hint } = useIndiaPostPincodeLookup(pincode);
  const filledFor = useRef("");

  useEffect(() => {
    filledFor.current = "";
  }, [fillKey]);

  useEffect(() => {
    if (!ready || (!city && !state)) return;
    const token = `${fillKey ?? ""}:${digits}`;
    if (filledFor.current === token) return;
    filledFor.current = token;
    onFill({ city, state });
  }, [city, digits, fillKey, onFill, ready, state]);

  if (!ready) return null;

  return <PincodeLocationHint loading={hint.loading} error={hint.error} offices={hint.offices} />;
}
