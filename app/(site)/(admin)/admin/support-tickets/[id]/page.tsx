import { SidekickTicketDetail } from "@/components/admin/sidekick-tickets/ticket-detail";

export const dynamic = "force-dynamic";

export default async function AdminSupportTicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SidekickTicketDetail id={id} />;
}
