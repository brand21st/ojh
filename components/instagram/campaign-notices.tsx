"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { indiaTime } from "@/components/instagram/india-time";
import { STORE_FIX, fixLink } from "@/components/instagram/overview";
import { INSTAGRAM_QUERY, Notice, errorText, putInCache, saveSettings } from "@/components/instagram/shared";
import { Button } from "@/components/ui/button";
import type { InstagramView } from "@/lib/api/v1/instagram";
import { useMe } from "@/lib/hooks/use-me";
import { meCan } from "@/lib/permissions/me";

/** What stops campaigns, on the list and on a campaign that should be sending. */

const SWITCHES = { commentsOn: "Campaign replies", storiesOn: "Story replies" };

export function useRepliesSwitch(name: keyof typeof SWITCHES = "commentsOn") {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => saveSettings({ [name]: on }),
    onSuccess: async (next) => {
      await putInCache(queryClient, INSTAGRAM_QUERY.queryKey, next);
      toast.success(`${SWITCHES[name]} are ${next.connection?.[name] ? "on" : "off"}.`);
    },
    onError: (error) => {
      toast.error(errorText(error));
      void queryClient.invalidateQueries({ queryKey: INSTAGRAM_QUERY.queryKey, exact: true });
    },
  });
}

export function TurnOnReplies() {
  const turn = useRepliesSwitch();
  return (
    <Button type="button" size="sm" variant="secondary" className="max-sm:h-11" disabled={turn.isPending} onClick={() => turn.mutate(true)}>
      {turn.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}
      Turn on
    </Button>
  );
}

const STORE_TEXT = {
  unpublished: "Your Mini Store is not published. Customers buy there, so no DM goes out until you publish it.",
  no_products: "Your Mini Store has no visible products, so no DM goes out.",
};

/** A lost login is shown above the tabs. */
export function CampaignProblems({
  view,
  repliesOff,
  waitUntil,
  canManage,
}: {
  view: InstagramView;
  /** What to say when campaign replies are off. Null when no campaign should be sending, or it is said elsewhere. */
  repliesOff: string | null;
  /** Set when a campaign that sends has to wait for Instagram's limit. */
  waitUntil: string | null;
  canManage: boolean;
}) {
  const canPay = meCan(useMe().data, "org.billing");
  const { connection, storeProblem: store } = view;
  return (
    <>
      {repliesOff && !connection?.commentsOn ? (
        <Notice title="Comments are not answered: campaign replies are off" action={canManage ? <TurnOnReplies /> : null}>
          <p>
            {repliesOff}
            {canManage ? "" : " Ask an owner or admin to turn replies on."}
          </p>
        </Notice>
      ) : null}
      {connection?.pauseReason === "plan" ? (
        <Notice title="Campaigns are stopped: your PostBus plan has ended" action={canPay ? fixLink("/dashboard/billing#plans", "Choose a plan") : null}>
          <p>Comments get no DM until a plan is active.{canPay ? "" : " Ask the owner of this workspace."}</p>
        </Notice>
      ) : null}
      {store ? (
        <Notice title="Campaigns cannot send products right now" action={canManage ? fixLink(STORE_FIX[store].href, STORE_FIX[store].label) : null}>
          <p>{STORE_TEXT[store]}</p>
        </Notice>
      ) : null}
      {waitUntil && connection?.commentsOn ? (
        <Notice title={`DMs are waiting until ${indiaTime(waitUntil)}`}>
          <p>Instagram allows only so many DMs in an hour. The waiting ones go out after that, up to 7 days after the comment.</p>
        </Notice>
      ) : null}
    </>
  );
}
