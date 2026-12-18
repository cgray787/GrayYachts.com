// In-memory stand-in for the GraySign portal API, for tests. It behaves the way
// GraySign is expected to: everything is filtered by profileId.

import { GraySignError, type GraySignPortalApi, type PortalEnvelope } from "./server";

export const MOCK_SIGN_TOKEN = "tok_synthetic_123";

export function createMockGraySign(byProfile: Record<string, PortalEnvelope[]>) {
  const calls: { method: string; profileId: string; envelopeId?: string }[] = [];
  const own = (profileId: string, envelopeId: string) => {
    const envelope = (byProfile[profileId] ?? []).find((e) => e.id === envelopeId);
    if (!envelope) throw new GraySignError(404);
    return envelope;
  };
  const pdf = (text: string) => new Response(text, { headers: { "Content-Type": "application/pdf" } });

  const api: GraySignPortalApi = {
    async listEnvelopes(profileId) {
      calls.push({ method: "listEnvelopes", profileId });
      return byProfile[profileId] ?? [];
    },
    async createSigningLink(profileId, envelopeId) {
      calls.push({ method: "createSigningLink", profileId, envelopeId });
      own(profileId, envelopeId);
      return `https://sign.example.test/s#${MOCK_SIGN_TOKEN}`;
    },
    async downloadSignedPdf(profileId, envelopeId, documentId) {
      calls.push({ method: "downloadSignedPdf", profileId, envelopeId });
      own(profileId, envelopeId);
      return pdf(`signed:${envelopeId}:${documentId}`);
    },
    async downloadCertificate(profileId, envelopeId) {
      calls.push({ method: "downloadCertificate", profileId, envelopeId });
      own(profileId, envelopeId);
      return pdf(`certificate:${envelopeId}`);
    },
  };
  return { api, calls };
}
