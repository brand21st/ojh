"use client";

import { useMe } from "@/lib/hooks/use-me";
import { FEATURE_GROUPS } from "@/lib/permissions/rbac";

/** The rows of the team access lists. Instagram stays out until it is open for this workspace. */
export function useFeatureGroups() {
  const instagram = useMe().data?.instagram?.open === true;
  return instagram ? FEATURE_GROUPS : FEATURE_GROUPS.filter((group) => group.key !== "instagram");
}
