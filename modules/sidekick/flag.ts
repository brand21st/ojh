/** SIDEKICK_ENABLED (env, default off). When off, the launcher hides and every sidekick route 404s. */
export function sidekickEnabled(): boolean {
  return process.env.SIDEKICK_ENABLED === "true";
}
