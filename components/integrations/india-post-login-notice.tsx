import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { IndiaPostLoginProblem } from "@/lib/dashboard/india-post-login-problem";

const COPY: Record<IndiaPostLoginProblem, { title: string; body: string; action: string }> = {
  refused: {
    title: "Log in to India Post again",
    body: "India Post did not accept your saved login. Your password may have changed. Parcels can't be booked until you log in again.",
    action: "Log in again",
  },
  blocked: {
    title: "India Post has blocked this login",
    body: "A new password will not fix this. Ask India Post to turn your account's login back on, then check it here.",
    action: "Check login",
  },
  unreachable: {
    title: "Your India Post login could not be checked",
    body: "India Post did not respond properly. Your login may be fine. Wait a few minutes, then check again.",
    action: "Check login",
  },
};

export function IndiaPostLoginNotice({
  problem,
  detail,
  busy,
  onLogin,
  onCheck,
}: {
  problem: IndiaPostLoginProblem;
  detail?: string | null;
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
          {detail && problem !== "unreachable" ? <p className="break-words text-xs opacity-80">{detail}</p> : null}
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
