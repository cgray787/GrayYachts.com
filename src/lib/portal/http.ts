// Shared HTTP helpers for the Client Portal API routes.
import { NextResponse } from "next/server";
import { PortalDataError } from "./server";

const NO_STORE = { "Cache-Control": "private, no-store" };

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export const unauthorized = () => json({ error: "unauthorized" }, 401);
// Same answer for "does not exist" and "not yours", so ids cannot be probed.
export const notFound = () => json({ error: "not_found" }, 404);
export const badRequest = (error: string) => json({ error }, 400);

export function routeError(error: unknown) {
  if (error instanceof PortalDataError) {
    console.error("[portal] data error", error.code ?? "unknown");
  } else {
    console.error("[portal] unexpected error");
  }
  return json({ error: "portal_unavailable" }, 503);
}
