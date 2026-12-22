"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/hooks/use-api";
import { formatRelative } from "@/lib/format";

type StaffRow = { userId: string; email: string; name: string | null; createdAt: string; lastActiveAt: string | null };

/** Super Admin only: who has the Sales & Marketing role. */
export function SalesStaffCard() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const staff = useQuery({
    queryKey: ["admin", "crm", "staff"],
    queryFn: () => api<{ staff: StaffRow[] }>("/api/admin/crm/staff"),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin", "crm"] });
  const add = useMutation({
    mutationFn: () => api("/api/admin/crm/staff", { method: "POST", body: JSON.stringify({ email }) }),
    onSuccess: async () => {
      toast.success("Added to Sales & Marketing.");
      setEmail("");
      await refresh();
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not add them."),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api(`/api/admin/crm/staff/${userId}`, { method: "DELETE" }),
    onSuccess: async () => {
      toast.success("Access removed.");
      await refresh();
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Could not remove them."),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Sales &amp; Marketing team</CardTitle>
        <p className="text-xs text-muted">
          Can use Sales &amp; Support, view the Accounts list and Affiliates. No billing, plans, wallet, settings or account
          actions.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim()) add.mutate();
          }}
        >
          <Input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Their PostBus login email"
            className="h-8 text-sm"
            aria-label="Staff email"
          />
          <Button size="sm" type="submit" disabled={add.isPending || !email.trim()}>
            <UserPlus className="size-4" />
            Add
          </Button>
        </form>
        <p className="text-[11px] text-muted">They must sign up at postbus.in and confirm their email first.</p>
        {staff.error ? (
          <p className="text-xs text-red-700">{staff.error instanceof Error ? staff.error.message : "Could not load."}</p>
        ) : null}
        <ul className="divide-y divide-border">
          {(staff.data?.staff ?? []).map((row) => (
            <li key={row.userId} className="flex items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{row.name ?? row.email}</p>
                <p className="truncate text-xs text-muted">
                  {row.email} · {row.lastActiveAt ? `seen ${formatRelative(row.lastActiveAt)}` : "not seen yet"}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${row.email}`}
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(`Remove Sales & Marketing access for ${row.email}?`)) remove.mutate(row.userId);
                }}
              >
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
          {staff.data && staff.data.staff.length === 0 ? (
            <li className="py-2 text-xs text-muted">Nobody yet.</li>
          ) : null}
        </ul>
      </CardContent>
    </Card>
  );
}
