'use client';
import { useEffect, useState } from 'react';
import { Ship } from 'lucide-react';
import { cn } from '@/lib/utils';
import { directListingPhoto, type YachtListing } from '@/lib/yacht-catalog';
import { announcePhoto, repairPhoto } from './use-catalog-photo-updates';

const photoBytes = new Map<string, Promise<string>>();

/** One network read per photo URL, shared by every card that shows that yacht. */
export function loadBoatPhoto(src: string, force = false): Promise<string> {
  if (force) photoBytes.delete(src);
  const existing = photoBytes.get(src);
  if (existing) return existing;
  const pending = fetch(src)
    .then(response => {
      if (!response.ok) throw new Error('No photo yet');
      return response.blob();
    })
    .then(blob => URL.createObjectURL(blob))
    .catch(error => {
      photoBytes.delete(src);
      throw error;
    });
  photoBytes.set(src, pending);
  return pending;
}

export function clearBoatPhotoCache() {
  photoBytes.clear();
}

export function YachtImage({ yacht, className, decorative = false }: { yacht: YachtListing; className?: string; decorative?: boolean }) {
  const [failedLocal, setFailedLocal] = useState<string | null>(null);
  const local = directListingPhoto(yacht.imageUrl);
  const useLocal = local != null && failedLocal !== local;
  const stable = useLocal ? local : (yacht.imageUrl?.startsWith('/api/yacht-image?id=') ? yacht.imageUrl : null);
  const [resolved, setResolved] = useState<{ id: string; url: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const src = stable ?? (resolved?.id === yacht.id ? resolved.url : null);
  useEffect(() => {
    if (!src || useLocal) {
      if (!src) setShown(null);
      return;
    }
    let active = true;
    loadBoatPhoto(src).then(url => {
      if (active) setShown(url);
    }).catch(() => {
      if (active) {
        setFailed(src);
        setMessage('No photo yet');
      }
    });
    return () => { active = false; };
  }, [src, useLocal]);
  useEffect(() => {
    if (stable || !yacht.url) return;
    let active = true;
    repairPhoto(yacht.url, yacht.imageUrl).then(imageUrl => {
      if (active) { setResolved({ id: yacht.id, url: imageUrl }); announcePhoto(yacht.id, imageUrl, yacht.imageUrl); }
    }).catch(() => { if (active) setMessage('No photo yet'); });
    return () => { active = false; };
  }, [stable, yacht.id, yacht.url, yacht.imageUrl]);
  const retry = async () => {
    setBusy(true); setMessage('');
    try {
      const imageUrl = await repairPhoto(yacht.url, yacht.imageUrl);
      const local = await loadBoatPhoto(imageUrl, true);
      setShown(local);
      setResolved({ id: yacht.id, url: imageUrl }); setFailed(null); announcePhoto(yacht.id, imageUrl);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Please retry.'); }
    finally { setBusy(false); }
  };
  const upload = async (file?: File) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { setMessage('Choose a photo under 8 MB.'); return; }
    setBusy(true); setMessage('');
    try {
      const response = await fetch('/api/yacht-image', { method: 'POST', body: file });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setResolved({ id: yacht.id, url: data.imageUrl }); setFailed(null); announcePhoto(yacht.id, data.imageUrl);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Upload failed.'); }
    finally { setBusy(false); }
  };
  const visible = shown && src !== failed;
  if (useLocal && local) {
    return (
      <div className={cn('absolute inset-0 bg-bg-secondary', className)}>
        {/* Local fleet file. The archive runs only if this file fails to load. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={local}
          alt={decorative ? '' : yacht.name}
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setFailedLocal(local)}
        />
      </div>
    );
  }
  return <div className={cn('absolute inset-0 bg-bg-secondary', className)}>
    {!visible && decorative && <div className="flex h-full items-center justify-center text-text-secondary"><Ship className="h-5 w-5 text-gold/60" /></div>}
    {!visible && !decorative && <div className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center text-text-secondary">
      <Ship className="h-6 w-6 shrink-0 text-gold/60" />
      <span className="text-xs" role="status">{busy ? 'Saving photo…' : message || 'Finding photo…'}</span>
      <div className="flex gap-3 text-xs text-gold">
        <button type="button" disabled={busy} onClick={retry} className="inline-flex min-h-11 items-center disabled:opacity-50">Retry photo</button>
        <label className={cn('flex min-h-11 cursor-pointer items-center', busy && 'pointer-events-none opacity-50')}>
          Upload photo<input aria-label={`Upload photo for ${yacht.name}`} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={busy}
            onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} />
        </label>
      </div>
    </div>}
    {visible && (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img key={shown} src={shown} alt={yacht.name} loading="lazy" className="absolute inset-0 h-full w-full object-cover"
        onError={() => { setFailed(src); setMessage('No photo yet'); }} />
    )}
  </div>;
}
