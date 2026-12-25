import { notFound } from "next/navigation";

/** Dev-only. Passes on the photos of the approved mockup, so that the image resizer accepts them. Nothing is kept in the repo. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const { id } = await params;
  if (!/^[0-9]+-[0-9a-f]+$/.test(id)) notFound();
  const photo = await fetch(`https://images.unsplash.com/photo-${id}?w=1920&q=75&fm=jpg`);
  if (!photo.ok) notFound();
  return new Response(photo.body, { headers: { "Content-Type": "image/jpeg" } });
}
