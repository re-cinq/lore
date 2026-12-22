import { z } from "zod";

export const LoginQuery = z.object({ return: z.string().min(1) });

/** GitHub comes back without a code, and with `error`, when the person cancels on its consent screen. */
export const CallbackQuery = z.object({
  code: z.string().min(1).optional(),
  error: z.string().optional(),
  state: z.string().min(1),
});

/** A redirect has no body; the schema only gives the generator something to name. */
export const RedirectSchema = z.null();

export const RedeemBody = z.object({ code: z.string().min(1) });

export const RedeemSchema = z.object({
  token: z.string(),
  expires_at: z.date(),
  user: z.object({
    login: z.string(),
    name: z.string(),
    avatar_url: z.string(),
  }),
});

export const MeSchema = z.object({
  login: z.string(),
  name: z.string(),
  avatar_url: z.string().nullable(),
  scopes: z.array(z.string()),
  started_at: z.string(),
  expires_at: z.string().nullable(),
});

/** `level` is the repository level asked about (ADR-054); left out, the question is whether the person can open the repository at all. */
export const AccessQuery = z.object({
  repo: z.string().min(1),
  level: z.enum(["read", "write", "maintain", "admin"]).optional(),
});

export const AccessSchema = z.object({ allowed: z.boolean() });

export const PairingBody = z.object({ client_kind: z.string().min(1).max(64) });

export const ConfirmBody = z.object({ code: z.string().min(1).max(32) });

export const ClaimBody = z.object({ secret: z.string().min(1).max(128) });

export const AvailableSchema = z.object({ available: z.boolean() });

export const LookupParams = z.object({ code: z.string().min(1).max(32) });

export const PairingInfoSchema = z.object({
  code: z.string(),
  client_kind: z.string(),
  created_at: z.date(),
  expires_at: z.date(),
});

export const PairingSchema = z.object({
  code: z.string(),
  secret: z.string(),
  expires_at: z.date(),
  pair_url: z.string().nullable(),
});
