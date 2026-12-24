type Gtag = (command: "event", name: string, params?: Record<string, string>) => void;

/** Google Analytics sign_up event. Sends the method only, never the person's details. */
export function trackSignUp(method: "email" | "whatsapp") {
  if (typeof window === "undefined") return;
  (window as Window & { gtag?: Gtag }).gtag?.("event", "sign_up", { method });
}
