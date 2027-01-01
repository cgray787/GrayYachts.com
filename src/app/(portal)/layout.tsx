import { Sidebar } from "@/components/portal/sidebar";
import { createClient } from "@/lib/supabase/server";
import { isGraySignEnabled } from "@/lib/graysign/server";
import { isAdmin } from "@/lib/admin";
import { isPortalUserRemoved } from "@/lib/portal/removed-login";

export default async function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let adminUser = false;
  let profile: {
    full_name: string | null;
    email: string | null;
    avatar_url: string | null;
  } | null = null;

  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      const supabase = await createClient();
      const {
        data: { user: signedIn },
      } = await supabase.auth.getUser();
      const user = signedIn && !isPortalUserRemoved(signedIn) ? signedIn : null;

      // Admin nav is decided from the verified auth email, the same check the
      // admin pages use. Clients never receive the admin links.
      adminUser = isAdmin(user?.email);

      if (user) {
        const { data } = await supabase
          .from("profiles")
          .select("full_name, email, avatar_url")
          .eq("id", user.id)
          .single();
        profile = data;
      }
    } catch {
      // Supabase not configured yet — use demo data
    }
  }

  return (
    <div className="flex min-h-screen">
      <Sidebar profile={profile} contractsEnabled={isGraySignEnabled()} isAdminUser={adminUser} />
      <main className="flex-1 overflow-y-auto p-4 pt-16 sm:p-8 sm:pt-16 lg:ml-60 lg:pt-8">{children}</main>
    </div>
  );
}
