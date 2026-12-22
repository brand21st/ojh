"use client";

import Link from "next/link";
import { useState } from "react";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarPlus, MessageCircle } from "lucide-react";
import {
  ActivityComposer,
  ActivityTimeline,
  FollowupList,
  NewFollowupDialog,
  useCrmTeam,
  useSalesBase,
  type CrmActivity,
  type CrmFollowup,
} from "@/components/admin/crm/crm-shared";
import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/hooks/use-api";
import { formatDate, formatRelative } from "@/lib/format";

type LeadDetail = {
  lead: {
    id: string;
    full_name: string | null;
    email: string | null;
    whatsapp_number: string | null;
    city: string | null;
    pincode: string | null;
    created_at: string;
    last_active_at?: string | null;
    emailConfirmed: boolean;
  };
  followups: CrmFollowup[];
  activities: CrmActivity[];
};

export default function SalesLeadPage() {
  const { id } = useParams<{ id: string }>();
  const team = useCrmTeam();
  const base = useSalesBase();
  const [newOpen, setNewOpen] = useState(false);
  const detail = useQuery({
    queryKey: ["admin", "crm", "lead", id],
    queryFn: () => api<LeadDetail>(`/api/admin/crm/leads/${id}`),
  });

  if (detail.isLoading) return <Skeleton className="h-96 w-full" />;
  if (detail.error || !detail.data) {
    return <p className="text-sm text-red-700">{detail.error instanceof Error ? detail.error.message : "Signup not found."}</p>;
  }
  const { lead, followups, activities } = detail.data;
  const name = lead.full_name ?? lead.email ?? "Signup";
  const digits = (lead.whatsapp_number ?? "").replace(/\D/g, "");

  return (
    <div className="space-y-6">
      <PageHeader
        title={name}
        description={`Signed up ${formatDate(lead.created_at)} · no workspace yet`}
        actions={
          <>
            <Link href={base} className="inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
              <ArrowLeft className="size-4" />
              Sales & Support
            </Link>
            {digits ? (
              <a
                href={`https://wa.me/${digits.length === 10 ? `91${digits}` : digits}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-sm hover:bg-surface-soft"
              >
                <MessageCircle className="size-4" />
                WhatsApp
              </a>
            ) : null}
            <Button size="sm" onClick={() => setNewOpen(true)}>
              <CalendarPlus className="size-4" />
              Follow-up
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap gap-2 text-sm">
        {lead.emailConfirmed ? <Badge variant="success">Confirmed</Badge> : <Badge variant="warning">Email not confirmed</Badge>}
        <span className="text-muted">{[lead.email, lead.whatsapp_number, lead.city, lead.pincode].filter(Boolean).join(" · ")}</span>
        {lead.last_active_at ? <span className="text-muted">· seen {formatRelative(lead.last_active_at)}</span> : null}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Follow-ups</CardTitle>
          </CardHeader>
          <FollowupList items={followups} team={team.data?.team} showTarget={false} />
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Activity</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <ActivityComposer target={{ leadUserId: lead.id }} />
            <ActivityTimeline items={activities} team={team.data?.team} />
          </CardContent>
        </Card>
      </div>
      <NewFollowupDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        target={{ leadUserId: lead.id, name }}
        team={team.data?.team}
      />
    </div>
  );
}
