"use client";

import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import type { PersonRole } from "@/lib/portal/access";
import { MAX_UPLOAD_BYTES, UPLOAD_ACCEPT, UPLOAD_KINDS, uploadErrorText, uploadKindsFor, type UploadKind } from "@/lib/portal/uploads";
import { cn } from "@/lib/utils";

interface Sent { name: string; ok: boolean; text: string }

/** Lets a client send photos and papers for one boat. Files go one at a time. */
export function UploadPanel({ vesselId, role, onSent }: { vesselId: string; role: PersonRole; onSent: () => void }) {
  const kinds = uploadKindsFor(role);
  const [kind, setKind] = useState<UploadKind>("photos");
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  // The boats load after the page does, so a "#send" link has to be followed here.
  useEffect(() => {
    if (window.location.hash === "#send") panel.current?.scrollIntoView({ block: "start" });
  }, []);
  if (kinds.length === 0) return null;

  async function send(files: File[]) {
    if (busy || files.length === 0) return;
    const results: Sent[] = [];
    setSent([]);
    for (const [i, file] of files.entries()) {
      setBusy(files.length === 1 ? "Sending your file" : `Sending ${i + 1} of ${files.length}`);
      let result: Sent = { name: file.name, ok: false, text: uploadErrorText(undefined) };
      if (file.size > MAX_UPLOAD_BYTES) result = { ...result, text: uploadErrorText("too_big") };
      else {
        try {
          const res = await fetch("/api/portal/vessels/" + encodeURIComponent(vesselId) + "/documents", {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream", "x-upload-kind": kind, "x-file-name": encodeURIComponent(file.name) },
            body: file,
          });
          const body = (await res.json().catch(() => ({}))) as { error?: string; already?: boolean };
          result = res.ok
            ? { name: file.name, ok: true, text: body.already ? "Already on file" : "Sent" }
            : { ...result, text: res.status === 401 ? "Please sign in again, then resend this file." : uploadErrorText(body.error) };
        } catch {
          // Keep the plain "try again" message.
        }
      }
      results.push(result);
      setSent([...results]);
    }
    setBusy(null);
    if (picker.current) picker.current.value = "";
    if (results.some((r) => r.ok)) onSent();
  }

  return (
    <section ref={panel} id="send" className="mb-6 scroll-mt-20 rounded-2xl border border-dashed border-gold/35 bg-bg-card p-5" aria-label="Send files to Gray Yachts">
      <h3 className="font-[family-name:var(--font-cormorant)] text-[22px] font-semibold text-text-primary">Send us photos or papers</h3>
      <p className="mt-0.5 text-[13px] text-text-secondary">What are you sending?</p>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="What you are sending">
        {kinds.map((k) => (
          <button
            key={k}
            type="button"
            disabled={busy !== null}
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={cn("min-h-11 rounded-full border px-4 text-sm transition-colors", kind === k ? "border-gold bg-gold/15 text-gold-hover" : "border-border text-text-secondary hover:border-gold/50")}
          >
            {UPLOAD_KINDS[k].label}
          </button>
        ))}
      </div>
      <input
        ref={picker}
        type="file"
        multiple
        accept={UPLOAD_KINDS[kind].photosOnly ? "image/*,.heic,.heif" : UPLOAD_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => void send([...(e.target.files ?? [])])}
      />
      <button
        type="button"
        disabled={busy !== null}
        onClick={() => picker.current?.click()}
        className="mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-gold px-5 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover disabled:opacity-60 sm:w-auto"
      >
        <Upload className="h-4 w-4" />
        {busy ?? "Choose files"}
      </button>
      <p className="mt-2 text-xs text-text-secondary">
        {UPLOAD_KINDS[kind].photosOnly ? "Photos" : "PDFs and photos"}, up to 20 MB each.
        {kind === "registration" ? " Only the boat's owners and Gray Yachts can see these." : ""}
      </p>
      <ul className="mt-3 space-y-1 text-[13px]" aria-live="polite">
        {sent.map((r, i) => (
          <li key={i} className={cn("break-words", r.ok ? "text-success" : "text-warning")}>{r.name}: {r.text}</li>
        ))}
      </ul>
    </section>
  );
}
