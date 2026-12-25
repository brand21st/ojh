import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  hasPlatformAdminRow,
  matchesPlatformAdminEmail,
  signedInHomePath,
} from "@/lib/admin/access";
import { classifyAuthSession, shouldRedirectToLogin } from "@/lib/auth/session/classify";
import { env } from "@/lib/env";
import { supabaseFetch } from "@/lib/supabase/fetch-timeout";
import { logInfo } from "@/lib/logger";
import {
  accessTokenNeedsServerRefresh,
  appendLegacyDomainExpiryHeaders,
  authStorageKeyFromSupabaseUrl,
  requestHasAuthCookie,
  supabaseAuthCookieOptions,
} from "@/lib/supabase/auth-cookies";

const AUTH_PATHS = ["/login", "/register", "/forgot-password", "/reset-password"];

type SessionOptions = {
  extraHeaders?: Headers;
  rewriteUrl?: URL;
};

function needsProxyGetUser(pathname: string) {
  return (
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/admin") ||
    pathname === "/sales" ||
    pathname.startsWith("/sales/") ||
    pathname.startsWith("/onboarding") ||
    // Not guarded here: the page itself sends signed-out sellers to login with its full address.
    pathname === "/oauth/authorize" ||
    AUTH_PATHS.some((path) => pathname.startsWith(path))
  );
}

export async function updateSession(request: NextRequest, options?: SessionOptions) {
  const requestHeaders = options?.extraHeaders ?? request.headers;
  const nextResponse = () =>
    options?.rewriteUrl
      ? NextResponse.rewrite(options.rewriteUrl, { request: { headers: requestHeaders } })
      : NextResponse.next({ request: { headers: requestHeaders } });
  let supabaseResponse = nextResponse();

  if (!env.supabaseUrl || !env.supabaseAnonKey) {
    return supabaseResponse;
  }

  const pathname = request.nextUrl.pathname;
  const isDashboard = pathname.startsWith("/dashboard");
  // /sales is the Sales & Marketing workspace; it needs a signed-in session like /admin.
  const isAdmin = pathname.startsWith("/admin") || pathname === "/sales" || pathname.startsWith("/sales/");
  const isOnboarding = pathname.startsWith("/onboarding");
  const isAuthPage = AUTH_PATHS.some((path) => pathname.startsWith(path));
  const isTrackingHost = Boolean(requestHeaders.get("x-tracking-subdomain"));

  if (!needsProxyGetUser(pathname) || isTrackingHost) {
    return supabaseResponse;
  }

  const cookieOptions = supabaseAuthCookieOptions({ secure: true });
  const storageKey = authStorageKeyFromSupabaseUrl(env.supabaseUrl);
  const requestCookies = request.cookies.getAll();
  const hasAuthCookie = requestHasAuthCookie(requestCookies);

  function finish(response: NextResponse) {
    appendLegacyDomainExpiryHeaders(response.headers, storageKey, true);
    return response;
  }

  if (!hasAuthCookie) {
    if ((isDashboard || isAdmin || isOnboarding) && !isTrackingHost) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("next", pathname);
      return finish(NextResponse.redirect(url));
    }
    return finish(supabaseResponse);
  }

  if (!isAuthPage && !accessTokenNeedsServerRefresh(requestCookies, storageKey)) {
    return finish(supabaseResponse);
  }

  const supabase = createServerClient(env.supabaseUrl, env.supabaseAnonKey, {
    cookieOptions,
    global: { fetch: supabaseFetch },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = nextResponse();
        cookiesToSet.forEach(({ name, value, options: setOptions }) =>
          supabaseResponse.cookies.set(name, value, setOptions)
        );
        appendLegacyDomainExpiryHeaders(supabaseResponse.headers, storageKey, true);
      },
    },
  });

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  const classification = classifyAuthSession({ user, error, hasAuthCookie });

  if (error || classification !== "AUTH_VALID") {
    logInfo("auth.session_classified", {
      classification,
      code: error?.code ?? null,
      status: error?.status ?? null,
      path: pathname,
    });
  }

  if (
    shouldRedirectToLogin(classification) &&
    (isDashboard || isAdmin || isOnboarding) &&
    !isTrackingHost
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    const redirect = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      redirect.cookies.set(cookie.name, cookie.value);
    });
    return finish(redirect);
  }

  if (user && classification === "AUTH_VALID" && (isAuthPage || isDashboard) && !isTrackingHost) {
    const email = (user.email ?? "").trim().toLowerCase();
    const isPlatformAdmin =
      matchesPlatformAdminEmail(email, env.platformAdminEmail) ||
      (await hasPlatformAdminRow(supabase, user.id, email));
    if (isAuthPage || (isDashboard && isPlatformAdmin)) {
      const url = request.nextUrl.clone();
      url.pathname = signedInHomePath(isPlatformAdmin);
      url.search = "";
      const redirect = NextResponse.redirect(url);
      supabaseResponse.cookies.getAll().forEach((cookie) => {
        redirect.cookies.set(cookie.name, cookie.value);
      });
      return finish(redirect);
    }
  }

  return finish(supabaseResponse);
}
