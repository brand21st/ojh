"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/hooks/use-api";

export type AiConnectionsResponse = {
  enabled: boolean;
  url: string | null;
  items: Array<{
    id: string;
    app: string;
    member_name: string;
    created_at: string;
    last_used_at: string | null;
    mine: boolean;
  }>;
};

export const AI_CONNECTIONS_QUERY = {
  queryKey: ["ai-connections"],
  queryFn: () => api<AiConnectionsResponse>("/api/v1/ai-connections"),
};

/** Shown only while this workspace may connect an AI app. */
export function AiConnectCard() {
  const query = useQuery(AI_CONNECTIONS_QUERY);
  if (!query.data?.enabled) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>ChatGPT and Claude</CardTitle>
        <CardDescription>Ask about your orders, parcels and rates from ChatGPT or Claude. View-only.</CardDescription>
      </CardHeader>
      <CardContent>
        <Link href="/dashboard/integrations/ai" className={buttonVariants({ size: "sm" })}>
          Connect
        </Link>
      </CardContent>
    </Card>
  );
}
