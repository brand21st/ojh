import { PageSkeleton } from "@/components/ai-accountant/skeletons";

/** Lets a tab open at once instead of after the server has answered. */
export default function Loading() {
  return <PageSkeleton />;
}
