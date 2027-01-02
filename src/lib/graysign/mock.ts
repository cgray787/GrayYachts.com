// In-memory stand-in for the GraySign portal API, for tests. It behaves the way
// GraySign does: a client sees an envelope only when the email
// (case-insensitive) is the recipient's and the recipient is linked to this
// account or to none (id null: sent before the client had an account).

import { GraySignError, type GraySignPortalApi, type PortalClient, type PortalEnvelope } from "./server";

export const MOCK_SIGN_TOKEN = "tok_synthetic_123";

export interface MockRecipient {
  id: string | null;
  email: string;
  envelopes: PortalEnvelope[];
}

export function createMockGraySign(recipients: MockRecipient[]) {
  const calls: { method: string; profileId: string; email: string; envelopeId?: string }[] = [];
  const list = (client: PortalClient) =>
    recipients
      .filter((r) => (r.id === null || r.id === client.id) && r.email.toLowerCase() === client.email.toLowerCase())
      .flatMap((r) => r.envelopes);
  const own = (client: PortalClient, envelopeId: string) => {
    const envelope = list(client).find((e) => e.id === envelopeId);
    if (!envelope) throw new GraySignError(404);
    return envelope;
  };
  const record = (method: string, client: PortalClient, envelopeId?: string) =>
    calls.push({ method, profileId: client.id, email: client.email, envelopeId });
  const pdf = (text: string) => ({ bytes: new TextEncoder().encode(text) });

  const api: GraySignPortalApi = {
    async listEnvelopes(client) {
      record("listEnvelopes", client);
      return list(client);
    },
    async createSigningLink(client, envelopeId) {
      record("createSigningLink", client, envelopeId);
      own(client, envelopeId);
      return `https://sign.example.test/s#${MOCK_SIGN_TOKEN}`;
    },
    async downloadSignedPdf(client, envelopeId, documentId) {
      record("downloadSignedPdf", client, envelopeId);
      own(client, envelopeId);
      return pdf(`signed:${envelopeId}:${documentId}`);
    },
    async downloadCertificate(client, envelopeId) {
      record("downloadCertificate", client, envelopeId);
      own(client, envelopeId);
      return pdf(`certificate:${envelopeId}`);
    },
  };
  return { api, calls };
}
