type Result = { data: unknown; error: { code?: string } | null };

/** Names the step and the database's code only: its own message can repeat what a customer wrote. */
export function unwrap<T>(step: string, { data, error }: Result): T {
  if (error) throw new Error(`Instagram: could not ${step} (${error.code ?? "no code"}).`);
  return data as T;
}
