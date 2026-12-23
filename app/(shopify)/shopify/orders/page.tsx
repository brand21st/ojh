import { ShopifyOrdersPage } from "@/components/shopify-app/orders-page";
import { ordersTabFromShow } from "@/components/shopify-app/orders-view";

export default async function ShopifyOrders({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { show } = await searchParams;
  return <ShopifyOrdersPage initialTab={ordersTabFromShow(show)} />;
}
