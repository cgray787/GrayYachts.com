// Portal sidebar navigation gating (Phase 1).
//
// Admin-only tools are hidden from client users. This is presentation only:
// every admin page still enforces its own isAdmin() check on the server.

export interface NavLike {
  href: string;
  subItems?: { href: string }[];
}

/** Route prefixes that only portal admins may see in navigation. */
export const ADMIN_NAV_PREFIXES = [
  "/portal/marine-tech",
  "/portal/content-review",
  "/portal/leads",
  "/portal/seller-inquiries",
] as const;

export function isAdminNavHref(href: string): boolean {
  const path = href.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return ADMIN_NAV_PREFIXES.some((p) => path === p || path.startsWith(p + "/"));
}

/** Returns the nav items a user may see. Non-admins never get admin links. */
export function visibleNavItems<T extends NavLike>(items: T[], isAdminUser: boolean): T[] {
  if (isAdminUser) return items;
  return items
    .filter((item) => !isAdminNavHref(item.href))
    .map((item) =>
      item.subItems ? { ...item, subItems: item.subItems.filter((s) => !isAdminNavHref(s.href)) } : item,
    );
}
