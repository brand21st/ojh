import type { NextRequest } from "next/server";
import { z } from "zod";
import { bundleInputSchema } from "@/modules/storefront/bundle-pricing";
import { listStoreBundles, saveStoreBundle } from "@/modules/storefront/bundles";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { rateLimit } from "@/lib/security/rate-limit";
import {
  adjustInventorySchema,
  categoryReorderSchema,
  categorySchema,
  categoryUpdateSchema,
  createProductSchema,
  inventoryAnalyticsQuery,
  inventoryMovementListQuery,
  productBulkUpdateSchema,
  productImageSlotQuery,
  productListQuery,
  productRecommendationsSchema,
  updateProductSchema,
} from "@/modules/products/schema";
import { getInventoryAnalytics } from "@/modules/products/analytics";
import { getInventoryOverview, inventoryOverviewQuery } from "@/modules/products/overview";
import {
  createCategory,
  deleteCategory,
  listCategories,
  removeCategoryImage,
  reorderCategories,
  updateCategory,
  uploadCategoryImage,
} from "@/modules/products/categories";
import { removeProductImage, uploadProductImage } from "@/modules/products/images";
import { replaceProductRecommendations } from "@/modules/products/recommendations";
import {
  adjustProductStock,
  bulkUpdateProducts,
  createProduct,
  deleteProduct,
  duplicateProduct,
  getProduct,
  listInventoryMovements,
  listProducts,
  updateProduct,
} from "@/modules/products/service";
import { getVariantGroup, saveVariantGroup, ungroupVariants } from "@/modules/products/variant-groups";
import { variantGroupInputSchema } from "@/modules/products/variant-options";
import { storefrontSettingsSchema, storefrontSlideSchema } from "@/modules/storefront/schema";
import {
  checkStoreAddress,
  deleteStorefrontSlide,
  duplicateStorefrontSlide,
  getStorefrontSettings,
  updateStoreAddress,
  updateStorefrontSettings,
  updateStorefrontSlide,
  uploadStorefrontAsset,
} from "@/modules/storefront/service";

export async function handleInventoryRoutes(
  request: NextRequest,
  supabase: SupabaseClient,
  ctx: TenantContext,
  key: string,
  method: string,
  slugs: string[]
) {
  if (slugs[0] === "inventory" && slugs[1] === "coupons") {
    const coupons = await import("@/modules/storefront/coupons/service");
    const { couponInputSchema, couponRangeSchema, couponStatusPatchSchema } = await import("@/modules/storefront/coupons/schema");
    if (slugs.length === 2) {
      if (method === "GET") return coupons.listCoupons(supabase, ctx, couponRangeSchema.parse(request.nextUrl.searchParams.get("range") ?? undefined));
      if (method === "POST") return coupons.createCoupon(supabase, ctx, couponInputSchema.parse(await request.json()));
    }
    const id = z.string().uuid().parse(slugs[2]);
    if (slugs.length === 3) {
      if (method === "PATCH") return coupons.updateCoupon(supabase, ctx, id, couponInputSchema.parse(await request.json()));
      if (method === "DELETE") return coupons.deleteCoupon(supabase, ctx, id);
    }
    if (slugs.length === 4 && slugs[3] === "status" && method === "POST") {
      return coupons.setCouponStatus(supabase, ctx, id, couponStatusPatchSchema.parse(await request.json()).status);
    }
    if (slugs.length === 4 && slugs[3] === "redemptions" && method === "GET") return coupons.listCouponRedemptions(supabase, ctx, id);
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown coupon route.");
  }
  if (key === "GET inventory/bundles") return listStoreBundles(supabase, ctx.organizationId);
  if (key === "POST inventory/bundles") return saveStoreBundle(supabase, ctx, null, bundleInputSchema.parse(await request.json()));
  if (slugs[0] === "inventory" && slugs[1] === "bundles" && slugs[2] && slugs.length === 3) {
    const id = z.string().uuid().parse(slugs[2]);
    if (method === "PATCH") return saveStoreBundle(supabase, ctx, id, bundleInputSchema.parse(await request.json()));
    if (method === "DELETE") {
      const { error } = await supabase.from("storefront_bundles").delete().eq("organization_id", ctx.organizationId).eq("id", id);
      if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not delete bundle.");
      return { deleted: true };
    }
  }
  if (slugs[0] === "inventory" && slugs[1] === "variant-groups") {
    if (key === "POST inventory/variant-groups") {
      return saveVariantGroup(supabase, ctx, null, variantGroupInputSchema.parse(await request.json()));
    }
    if (slugs.length === 3) {
      const id = z.string().uuid().parse(slugs[2]);
      if (method === "GET") return getVariantGroup(supabase, ctx, id);
      if (method === "PATCH") return saveVariantGroup(supabase, ctx, id, variantGroupInputSchema.parse(await request.json()));
      if (method === "DELETE") return ungroupVariants(supabase, ctx, id);
    }
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown variant group route.");
  }
  if (key === "GET products") {
    const parsed = productListQuery.parse(Object.fromEntries(request.nextUrl.searchParams));
    return listProducts(supabase, ctx, parsed);
  }

  if (slugs[0] === "products" && slugs[1] === "ai-image") {
    const studio = await import("@/modules/ai-image/service");
    if (key === "GET products/ai-image/quote") return studio.quoteImageStudio();
    if (key === "POST products/ai-image/sessions") {
      const body = studio.createSessionSchema.parse(await request.json().catch(() => ({})));
      return studio.createImageStudioSession(supabase, ctx, body.productId);
    }
    if (method === "POST" && slugs[2] === "sessions" && slugs[3] && slugs[4] === "source") {
      const form = await request.formData();
      const file = form.get("image") ?? form.get("file");
      if (!(file instanceof File) || file.size === 0) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a product photo to enhance.");
      }
      return studio.uploadStudioSource(supabase, ctx, slugs[3], file);
    }
    if (method === "GET" && slugs[2] === "sessions" && slugs[3] && !slugs[4]) {
      return studio.listStudioSession(supabase, ctx, slugs[3]);
    }
    if (key === "POST products/ai-image/enhance-prompt") {
      const enhance = await import("@/modules/ai-image/enhance-prompt");
      return enhance.enhanceStudioPrompt(enhance.enhanceStudioPromptSchema.parse(await request.json()), {
        organizationId: ctx.organizationId,
        supabase,
      });
    }
    if (key === "POST products/ai-image/jobs") {
      return studio.enqueueImageStudioJob(supabase, ctx, studio.createJobSchema.parse(await request.json()));
    }
    if (key === "POST products/ai-image/cover-jobs") {
      return studio.enqueueCoverJob(supabase, ctx, studio.createCoverJobSchema.parse(await request.json()));
    }
    if (method === "GET" && slugs[2] === "jobs" && slugs[3] && !slugs[4]) {
      return studio.getImageStudioJob(supabase, ctx, slugs[3]);
    }
    if (method === "POST" && slugs[2] === "jobs" && slugs[3] && slugs[4] === "select") {
      const body = studio.selectSchema.parse(await request.json());
      return studio.selectGeneratedAssets(supabase, ctx, slugs[3], body.assetIds);
    }
    if (key === "POST products/ai-image/attach") {
      return studio.attachSelectedToProduct(supabase, ctx, studio.attachSchema.parse(await request.json()));
    }
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown image studio route.");
  }

  if (key === "POST products/ai-copy") {
    const { generateProductCopy, productAiCopySchema } = await import("@/modules/openrouter/product-copy");
    const body = productAiCopySchema.parse(await request.json());
    return generateProductCopy(body, { organizationId: ctx.organizationId, supabase });
  }

  if (key === "POST products") {
    const body = createProductSchema.parse(await request.json());
    return createProduct(supabase, ctx, body);
  }

  if (key === "GET inventory/movements") {
    const parsed = inventoryMovementListQuery.parse(Object.fromEntries(request.nextUrl.searchParams));
    return listInventoryMovements(supabase, ctx, parsed);
  }

  if (method === "GET" && slugs[0] === "products" && slugs[1] && !slugs[2]) {
    return getProduct(supabase, ctx, slugs[1]);
  }

  if (method === "PATCH" && slugs[0] === "products" && slugs[1] && !slugs[2]) {
    const body = updateProductSchema.parse(await request.json());
    return updateProduct(supabase, ctx, slugs[1], body);
  }

  if (method === "DELETE" && slugs[0] === "products" && slugs[1] && !slugs[2]) {
    return deleteProduct(supabase, ctx, slugs[1]);
  }

  if (method === "POST" && slugs[0] === "products" && slugs[1] && slugs[2] === "images") {
    const form = await request.formData();
    const file = form.get("image") ?? form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a product photo to upload.");
    }
    const slotRaw = form.get("slot");
    const slot =
      slotRaw == null || String(slotRaw).trim() === ""
        ? undefined
        : productImageSlotQuery.parse({ slot: slotRaw }).slot;
    return uploadProductImage(supabase, ctx, slugs[1], file, slot);
  }

  if (method === "DELETE" && slugs[0] === "products" && slugs[1] && slugs[2] === "images") {
    const slot = productImageSlotQuery.parse(Object.fromEntries(request.nextUrl.searchParams)).slot;
    return removeProductImage(supabase, ctx, slugs[1], slot);
  }

  if (method === "POST" && slugs[0] === "products" && slugs[1] && slugs[2] === "adjustments") {
    const body = adjustInventorySchema.parse(await request.json());
    const adjusted = await adjustProductStock(supabase, ctx, slugs[1], body);
    const { queueStockPush } = await import("@/modules/products/store-sync");
    queueStockPush(ctx.organizationId, [slugs[1]]);
    return adjusted;
  }

  if (key === "GET inventory/analytics") {
    return getInventoryAnalytics(
      supabase,
      ctx,
      inventoryAnalyticsQuery.parse(Object.fromEntries(request.nextUrl.searchParams))
    );
  }

  if (key === "GET inventory/overview") {
    return getInventoryOverview(
      supabase,
      ctx,
      inventoryOverviewQuery.parse(Object.fromEntries(request.nextUrl.searchParams))
    );
  }

  if (key === "GET inventory/summary") {
    const analytics = await getInventoryAnalytics(supabase, ctx, { range: "30d" });
    return {
      totalProducts: analytics.totalProducts,
      activeProducts: analytics.activeProducts,
      totalStock: analytics.totalStock,
      lowStock: analytics.lowStock,
      outOfStock: analytics.outOfStock,
    };
  }

  if (key === "POST products/bulk") {
    return bulkUpdateProducts(supabase, ctx, productBulkUpdateSchema.parse(await request.json()));
  }

  if (method === "POST" && slugs[0] === "products" && slugs[1] && slugs[2] === "duplicate") {
    return duplicateProduct(supabase, ctx, slugs[1]);
  }

  if (method === "GET" && slugs[0] === "products" && slugs[1] && slugs[2] === "recommendations") {
    const product = await getProduct(supabase, ctx, slugs[1]);
    return {
      upsellProductIds: product.upsellProductIds ?? [],
      crossSellProductIds: product.crossSellProductIds ?? [],
    };
  }

  if (method === "PUT" && slugs[0] === "products" && slugs[1] && slugs[2] === "recommendations") {
    const body = productRecommendationsSchema.parse(await request.json());
    await getProduct(supabase, ctx, slugs[1]);
    return replaceProductRecommendations(supabase, ctx, slugs[1], body);
  }

  if (key === "GET inventory/import/sources") {
    const { listProductImportSources } = await import("@/modules/products/store-import");
    const { getLiveSyncStates } = await import("@/modules/products/store-sync");
    const [sources, liveSync] = await Promise.all([
      listProductImportSources(supabase, ctx.organizationId),
      getLiveSyncStates(ctx.organizationId),
    ]);
    return { sources: sources.map((source) => ({ ...source, liveSync: liveSync[source.source] })) };
  }

  if (key === "PUT inventory/import/live-sync") {
    if (!rateLimit(`product-live-sync:${ctx.organizationId}`, 20, 10 * 60_000).ok) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many changes. Wait a few minutes and try again.");
    }
    const { productSyncToggleSchema, setLiveSync } = await import("@/modules/products/store-sync");
    return setLiveSync(supabase, ctx, productSyncToggleSchema.parse(await request.json().catch(() => ({}))));
  }

  if (key === "POST inventory/import") {
    // Each call is one time-boxed batch; a full catalogue is a few dozen calls at most.
    if (!rateLimit(`product-import:${ctx.organizationId}`, 120, 10 * 60_000).ok) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many import requests. Wait a few minutes and try again.");
    }
    const { productImportSchema, runProductImport } = await import("@/modules/products/store-import");
    return runProductImport(supabase, ctx, productImportSchema.parse(await request.json().catch(() => ({}))));
  }

  if (key === "GET inventory/categories") {
    return listCategories(supabase, ctx);
  }

  if (key === "POST inventory/categories") {
    // imagePath is server-managed (upload/remove endpoints); never accept it from the client.
    const body = categorySchema.parse(await request.json());
    return createCategory(supabase, ctx, { ...body, imagePath: undefined });
  }

  if (key === "POST inventory/categories/reorder") {
    return reorderCategories(supabase, ctx, categoryReorderSchema.parse(await request.json()));
  }

  if (method === "PATCH" && slugs[0] === "inventory" && slugs[1] === "categories" && slugs[2]) {
    const body = categoryUpdateSchema.parse(await request.json());
    return updateCategory(supabase, ctx, slugs[2], { ...body, imagePath: undefined });
  }

  if (
    method === "POST" &&
    slugs[0] === "inventory" &&
    slugs[1] === "categories" &&
    slugs[2] &&
    slugs[3] === "image"
  ) {
    const form = await request.formData();
    const file = form.get("image") ?? form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a category image to upload.");
    }
    return uploadCategoryImage(supabase, ctx, slugs[2], file);
  }

  if (
    method === "DELETE" &&
    slugs[0] === "inventory" &&
    slugs[1] === "categories" &&
    slugs[2] &&
    slugs[3] === "image"
  ) {
    return removeCategoryImage(supabase, ctx, slugs[2]);
  }

  if (method === "DELETE" && slugs[0] === "inventory" && slugs[1] === "categories" && slugs[2]) {
    return deleteCategory(supabase, ctx, slugs[2]);
  }

  if (slugs[0] === "inventory" && slugs[1] === "covers") {
    const covers = await import("@/modules/storefront/covers");
    const { storefrontCoverSchema } = await import("@/modules/storefront/schema");
    if (key === "GET inventory/covers") return covers.listCovers(supabase, ctx);
    if (key === "GET inventory/covers/analytics") {
      const days = Number(request.nextUrl.searchParams.get("days") ?? 7);
      return covers.coverAnalytics(supabase, ctx, Number.isFinite(days) ? Math.min(90, Math.max(1, days)) : 7);
    }
    if (key === "POST inventory/covers/ai-copy") {
      const copy = await import("@/modules/openrouter/cover-copy");
      return copy.generateCoverCopy(copy.coverCopySchema.parse(await request.json()), {
        organizationId: ctx.organizationId,
        supabase,
      });
    }
    if (key === "POST inventory/covers/jobs") {
      const studio = await import("@/modules/ai-image/service");
      return studio.enqueueCoverJob(supabase, ctx, studio.createCoverJobSchema.parse(await request.json()));
    }
    if (key === "POST inventory/covers" && method === "POST" && slugs.length === 2) {
      const formType = request.headers.get("content-type") ?? "";
      if (formType.includes("multipart/form-data")) {
        const form = await request.formData();
        const file = form.get("image") ?? form.get("file");
        if (!(file instanceof File) || file.size === 0) {
          throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a cover image to upload.");
        }
        const kind = form.get("kind") === "mobile" ? "mobile" : "desktop";
        return covers.uploadCoverImage(supabase, ctx, file, kind);
      }
      const body = storefrontCoverSchema.parse(await request.json());
      if (!body.desktopImagePath) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Upload a cover image first.");
      }
      return covers.createCover(supabase, ctx, { ...body, imagePath: body.desktopImagePath });
    }
    if (slugs[2] && slugs.length === 3 && method === "GET") return covers.getCover(supabase, ctx, slugs[2]);
    if (slugs[2] && slugs.length === 3 && method === "PATCH") {
      return covers.updateCover(supabase, ctx, slugs[2], storefrontCoverSchema.parse(await request.json()));
    }
    if (slugs[2] && slugs[3] === "duplicate" && method === "POST") {
      return covers.duplicateCover(supabase, ctx, slugs[2]);
    }
    if (slugs[2] && slugs[3] === "archive" && method === "POST") {
      return covers.archiveCover(supabase, ctx, slugs[2]);
    }
    if (slugs[2] && slugs[3] === "image" && method === "POST") {
      const form = await request.formData();
      const file = form.get("image") ?? form.get("file");
      if (!(file instanceof File) || file.size === 0) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a cover image to upload.");
      }
      const kind = form.get("kind") === "mobile" ? "mobile" : "desktop";
      return covers.uploadCoverImage(supabase, ctx, file, kind, slugs[2]);
    }
    if (slugs[2] && slugs[3] === "apply" && method === "POST") {
      const body = z
        .object({
          desktopPath: z.string().optional(),
          mobilePath: z.string().optional(),
          desktopImagePath: z.string().optional(),
          mobileImagePath: z.string().optional(),
          sourceAssetId: z.string().uuid().optional(),
          aiAssetId: z.string().uuid().optional(),
        })
        .parse(await request.json());
      return covers.applyGeneratedCoverAsset(supabase, ctx, slugs[2], {
        desktopPath: body.desktopPath ?? body.desktopImagePath,
        mobilePath: body.mobilePath ?? body.mobileImagePath,
        sourceAssetId: body.sourceAssetId,
        aiAssetId: body.aiAssetId,
      });
    }
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown cover route.");
  }

  if (slugs[0] === "inventory" && slugs[1] === "storefront" && (slugs[2] === "builder" || slugs[2] === "versions" || slugs[2] === "analytics")) {
    const builder = await import("@/modules/storefront/builder");
    if (key === "GET inventory/storefront/builder") return builder.getStoreBuilderState(supabase, ctx);
    if (key === "GET inventory/storefront/builder/ai" || key === "POST inventory/storefront/builder/ai") {
      const ai = await import("@/modules/storefront/ai-site");
      if (method === "GET") return ai.siteBuilderAiStatus(supabase, ctx);
      return ai.generateAiSite(supabase, ctx, ai.aiSiteRequestSchema.parse(await request.json()));
    }
    if (key === "GET inventory/storefront/builder/product-summaries") {
      const ids = z.array(z.string().uuid()).max(100).parse((request.nextUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean));
      const { loadFeaturedProductSummaries } = await import("@/modules/storefront/service");
      return loadFeaturedProductSummaries(supabase, ctx.organizationId, ids);
    }
    if (key === "PUT inventory/storefront/builder/draft") return builder.saveStoreDraft(supabase, ctx, builder.storeDraftSchema.parse(await request.json()));
    if (key === "DELETE inventory/storefront/builder/draft") return builder.discardStoreDraft(supabase, ctx);
    if (key === "POST inventory/storefront/builder/publish") return builder.publishStoreDraft(supabase, ctx, builder.publishSchema.parse(await request.json().catch(() => ({}))));
    if (key === "POST inventory/storefront/builder/revert-classic") {
      if (ctx.role !== "OWNER" && ctx.role !== "ADMIN") throw new AppError(ERROR_CODES.FORBIDDEN, "Only owners and admins can switch the store layout.");
      return builder.revertToClassicLayout(supabase, ctx);
    }
    if (key === "PATCH inventory/storefront/builder/category") return builder.setBusinessCategory(supabase, ctx, builder.businessCategorySchema.parse(await request.json()));
    if (key === "GET inventory/storefront/versions") return builder.listStoreLayoutVersions(supabase, ctx);
    if (method === "POST" && slugs[2] === "versions" && slugs[3] && slugs[4] === "restore" && slugs.length === 5) {
      return builder.restoreStoreLayoutVersion(supabase, ctx, slugs[3]);
    }
    if (key === "GET inventory/storefront/analytics") {
      return builder.storefrontAnalytics(supabase, ctx, builder.storefrontAnalyticsRangeSchema.parse(request.nextUrl.searchParams.get("range") ?? undefined));
    }
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown store builder route.");
  }

  if (slugs[0] === "inventory" && slugs[1] === "storefront" && slugs[2] === "pages") {
    const pages = await import("@/modules/storefront/pages/service");
    if (key === "GET inventory/storefront/pages") return pages.listStorePages(supabase, ctx);
    if (key === "POST inventory/storefront/pages") return pages.createStorePage(supabase, ctx, pages.createStorePageSchema.parse(await request.json()));
    if (key === "GET inventory/storefront/pages/facts") {
      const { loadStoreFacts } = await import("@/modules/storefront/pages/load-facts");
      return loadStoreFacts(supabase, ctx.organizationId);
    }
    if (key === "POST inventory/storefront/pages/image") {
      const form = await request.formData();
      const file = form.get("image") ?? form.get("file");
      if (!(file instanceof File) || file.size === 0) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose an image to upload.");
      }
      return pages.uploadStorePageImage(supabase, ctx, file);
    }
    if (slugs[3]) {
      const id = z.string().uuid().parse(slugs[3]);
      const action = `${method} ${slugs.slice(4).join("/")}`.trim();
      if (action === "GET") return pages.getStorePage(supabase, ctx, id);
      if (action === "DELETE") return pages.deleteStorePage(supabase, ctx, id);
      if (action === "PUT draft") return pages.saveStorePageDraft(supabase, ctx, id, pages.saveStorePageSchema.parse(await request.json()));
      if (action === "DELETE draft") {
        return pages.discardStorePageDraft(supabase, ctx, id, pages.discardStorePageQuery.parse(Object.fromEntries(request.nextUrl.searchParams)));
      }
      if (action === "POST publish") return pages.publishStorePage(supabase, ctx, id, pages.publishStorePageSchema.parse(await request.json()));
      if (action === "POST hide") return pages.hideStorePage(supabase, ctx, id);
      if (action === "POST duplicate") return pages.duplicateStorePage(supabase, ctx, id);
    }
    throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown store page route.");
  }

  if (key === "GET inventory/storefront") {
    return getStorefrontSettings(supabase, ctx);
  }

  if (key === "PATCH inventory/storefront") {
    return updateStorefrontSettings(supabase, ctx, storefrontSettingsSchema.parse(await request.json()));
  }

  if (key === "GET inventory/storefront/address") {
    // Live availability checks fire as the merchant types; cap them so the namespace cannot be enumerated.
    if (!rateLimit(`store-address-check:${ctx.organizationId}:${ctx.userId}`, 40, 60_000).ok) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many checks. Wait a moment and try again.");
    }
    return checkStoreAddress(supabase, ctx, request.nextUrl.searchParams.get("slug") ?? "");
  }

  if (key === "PATCH inventory/storefront/address") {
    if (!rateLimit(`store-address-change:${ctx.organizationId}`, 5, 10 * 60_000).ok) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many address changes. Try again in a few minutes.");
    }
    const body = (await request.json().catch(() => ({}))) as { slug?: unknown };
    return updateStoreAddress(supabase, ctx, body.slug);
  }

  if (key === "POST inventory/storefront/logo") {
    const form = await request.formData();
    const file = form.get("image") ?? form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a logo to upload.");
    }
    return uploadStorefrontAsset(supabase, ctx, file, "logo");
  }

  if (key === "POST inventory/storefront/qr") {
    const form = await request.formData();
    const file = form.get("image") ?? form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a QR image to upload.");
    }
    return uploadStorefrontAsset(supabase, ctx, file, "qr");
  }

  if (key === "POST inventory/storefront/slides") {
    const form = await request.formData();
    const file = form.get("image") ?? form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Choose a cover image to upload.");
    }
    return uploadStorefrontAsset(supabase, ctx, file, "slide");
  }

  if (method === "PATCH" && slugs[0] === "inventory" && slugs[1] === "storefront" && slugs[2] === "slides" && slugs[3]) {
    return updateStorefrontSlide(supabase, ctx, slugs[3], storefrontSlideSchema.parse(await request.json()));
  }

  if (
    method === "POST" &&
    slugs[0] === "inventory" &&
    slugs[1] === "storefront" &&
    slugs[2] === "slides" &&
    slugs[3] &&
    slugs[4] === "duplicate"
  ) {
    return duplicateStorefrontSlide(supabase, ctx, slugs[3]);
  }

  if (method === "DELETE" && slugs[0] === "inventory" && slugs[1] === "storefront" && slugs[2] === "slides" && slugs[3]) {
    return deleteStorefrontSlide(supabase, ctx, slugs[3]);
  }

  return null;
}
