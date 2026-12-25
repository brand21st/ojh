"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { InstagramLogo } from "@/components/brand/instagram-logo";
import { INSTAGRAM_QUERY, InstagramStatus, LoadError } from "@/components/instagram/shared";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";

/** Shown only while Instagram is open for this workspace. */
export function InstagramCard() {
  const open = useMe().data?.instagram?.open === true;
  const query = useQuery({ ...INSTAGRAM_QUERY, enabled: open });
  // Refused: this member manages integrations but may not open Instagram.
  if (!open || (query.error instanceof ApiError && query.error.status === 403)) return null;
  if (!query.data) {
    return query.isError ? (
      <Card>
        <CardHeader className="pb-0">
          <CardTitle>
            <InstagramLogo />
          </CardTitle>
        </CardHeader>
        <LoadError what="Your Instagram connection" onRetry={() => void query.refetch()} />
      </Card>
    ) : null;
  }
  const { connection } = query.data;
  const live = connection && connection.status !== "DISCONNECTED";
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle>
            <InstagramLogo />
          </CardTitle>
          <InstagramStatus status={connection?.status} />
        </div>
        <CardDescription>
          {live && connection.username ? `Connected as @${connection.username}. ` : ""}
          Reply to messages with AI, and send your products to people who write to you or comment on your posts.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Link href="/dashboard/integrations/instagram" className={buttonVariants({ size: "sm", className: "max-sm:h-11" })}>
          {!live ? "Connect" : connection.status === "RECONNECT_NEEDED" ? "Reconnect" : "Open Instagram"}
        </Link>
      </CardContent>
    </Card>
  );
}
