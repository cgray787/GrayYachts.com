import { cn } from "@/lib/utils";

/** The boat's first private photo, or the designed gradient when there is none. */
export function YachtPhoto({ url, gradient, className }: { url: string | null; gradient: string; className: string }) {
  if (!url) return <div className={cn("bg-gradient-to-br", gradient, className)} />;
  // Served by the portal after its access check; the image optimizer would keep a copy outside it.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt="" className={cn("w-full object-cover", className)} />;
}
