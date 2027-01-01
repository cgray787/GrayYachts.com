// Has this login been removed? Server-side twin of the database check in
// supabase/migrations/016_portal_immediate_revoke.sql, for routes that call
// other services (service-role database, storage, GraySign) with their own
// credentials, where the caller's row-level security does not apply.
//
// Pass the user returned by supabase.auth.getUser(), never one decoded from a
// cookie. No imports, so middleware can use it too.

export interface LoginState {
  banned_until?: unknown;
  deleted_at?: unknown;
  app_metadata?: { [key: string]: unknown } | null;
}

/** True for a banned, soft-deleted or access-removed login. Fails closed. */
export function isPortalUserRemoved(user: object): boolean {
  const { banned_until, deleted_at, app_metadata } = user as LoginState;
  if (deleted_at || app_metadata?.portal_access_disabled_at) return true;
  if (!banned_until) return false;
  const until = typeof banned_until === "string" ? Date.parse(banned_until) : NaN;
  return Number.isNaN(until) || until > Date.now();
}
