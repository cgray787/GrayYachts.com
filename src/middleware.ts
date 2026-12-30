import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { isSupabaseConfigured, getSupabaseConfig } from "@/lib/supabase/config";
import { isPasswordFlowPath } from "@/lib/portal/password-screens";
import { isPortalUserRemoved } from "@/lib/portal/removed-login";

function toLogin(request: NextRequest, reason?: string) {
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.searchParams.set("redirect", request.nextUrl.pathname);
  if (reason) url.searchParams.set("reason", reason);
  return NextResponse.redirect(url);
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Password flow pages: tell the root layout the path so it leaves out the
  // Google tag, and keep the pages out of caches. No auth work here. The
  // header is always reset from the path, so a client cannot forge it.
  if (isPasswordFlowPath(pathname)) {
    // Next.js hides headers it sets for middleware overrides unless the header
    // was also on the incoming request, so make sure it is present first.
    request.headers.set("x-gy-pathname", pathname);
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-gy-pathname", pathname);
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  }

  // The yacht catalog and comparison tools used to live behind the client
  // portal. They are public now, so keep old bookmarks and inbound links
  // working. This must run BEFORE the auth check below, otherwise the
  // redirect would bounce anonymous visitors to /login first.
  const PUBLIC_TOOL_REDIRECTS: Record<string, string> = {
    "/portal/compare-yachts": "/compare",
    "/portal/yacht-catalog": "/catalog",
  };
  const movedTo = PUBLIC_TOOL_REDIRECTS[pathname.replace(/\/$/, "")];
  if (movedTo) {
    const url = request.nextUrl.clone();
    url.pathname = movedTo;
    url.search = "";
    return NextResponse.redirect(url);
  }

  const isPortal = pathname.startsWith("/portal");

  // FAIL CLOSED. This previously returned NextResponse.next() when the env vars
  // were missing, which served the entire client portal with no auth check at
  // all — the same misconfiguration that broke login would have silently opened
  // /portal to anonymous visitors. Missing config must never mean "let them in".
  if (!isSupabaseConfigured()) {
    return isPortal ? toLogin(request, "config") : NextResponse.next({ request });
  }

  const { url: supabaseUrl, anonKey } = getSupabaseConfig();

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  // getUser() also refreshes an expiring session and writes the rotated cookies
  // through setAll above — that refresh is why this must run on every portal
  // request, and why the response returned below must be `supabaseResponse`
  // (returning a fresh NextResponse would drop the new cookies and log the
  // user out mid-session).
  let user = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user && !isPortalUserRemoved(data.user) ? data.user : null;
  } catch {
    // Supabase unreachable / transient network fault. Treat as unauthenticated
    // rather than crashing the request — the user lands on login and can retry.
    user = null;
  }

  if (!user && isPortal) return toLogin(request);

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/portal/:path*",
    "/auth/:path*",
    "/reset-password",
    "/reset-password/:path*",
    "/forgot-password",
    "/forgot-password/:path*",
  ],
};
