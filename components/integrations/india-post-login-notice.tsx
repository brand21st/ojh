import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { IndiaPostLoginProblem } from "@/lib/dashboard/india-post-login-problem";

const COPY: Record<IndiaPostLoginProblem, { title: string; body: string; action: string }> = {
  refused: {
    title: "Please log in to India Post again",
    body: "Log out, then log in again to keep booking parcels. If it still doesn't work, contact India Post.",
    action: "Log in again",
  },
  unreachable: {
    title: "India Post is not responding",
    body: "Please wait a few minutes, then check your login again.",
    action: "Check login",
  },
};

export function IndiaPostLoginNotice({
  problem,
  busy,
  onLogin,
  onCheck,
}: {
  problem: IndiaPostLoginProblem;
  busy?: boolean;
  onLogin: () => void;
  onCheck: () => void;
}) {
  const copy = COPY[problem];
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3.5 text-red-900 sm:flex-row sm:items-center dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold">{copy.title}</p>
          <p className="text-sm">{copy.body}</p>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        className="shrink-0 self-start sm:self-auto"
        disabled={busy}
        onClick={problem === "refused" ? onLogin : onCheck}
      >
        {busy ? "Checking…" : copy.action}
      </Button>
    </div>
  );
}
