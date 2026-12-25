import { StorePageEditor } from "@/components/store-builder/page-editor";

export default async function StoreBuilderPageEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StorePageEditor id={id} />;
}
