/**
 * Built-in email + password accounts (M1 design §4, ADR-0011). Request bodies for
 * `POST /v1/auth/register` and `POST /v1/auth/login` and the DTOs the auth routes return. The web
 * forms reuse the same schemas so client and server never disagree about what is valid.
 */
import { z } from 'zod';

import { emailSchema, type Uuid } from '../schemas.js';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
export const ORG_NAME_MIN_LENGTH = 1;
export const ORG_NAME_MAX_LENGTH = 120;

/**
 * Password as typed: never trimmed, lowercased or otherwise normalised (a leading space is part
 * of the secret). The upper bound keeps scrypt input sizes predictable.
 */
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `password must be at most ${PASSWORD_MAX_LENGTH} characters`);

/** Organisation display name, trimmed, 1..120. */
export const orgNameSchema = z
  .string()
  .trim()
  .min(ORG_NAME_MIN_LENGTH, 'organisation name must not be empty')
  .max(ORG_NAME_MAX_LENGTH, `organisation name must be at most ${ORG_NAME_MAX_LENGTH} characters`);

export const registerBodySchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  /** Defaults (server-side) to the email local part when omitted. */
  orgName: orgNameSchema.optional(),
});
export type RegisterBody = z.infer<typeof registerBodySchema>;
export type RegisterBodyInput = z.input<typeof registerBodySchema>;

export const loginBodySchema = z.object({
  email: emailSchema,
  /** Only "present and not absurdly long": a wrong password must look exactly like an unknown email. */
  password: z
    .string()
    .min(1, 'password is required')
    .max(PASSWORD_MAX_LENGTH, `password must be at most ${PASSWORD_MAX_LENGTH} characters`),
});
export type LoginBody = z.infer<typeof loginBodySchema>;
export type LoginBodyInput = z.input<typeof loginBodySchema>;

// ---------------------------------------------------------------------------
// Membership roles and DTOs (M1 design §4.2). Dates are ISO-8601 UTC strings.
// ---------------------------------------------------------------------------

/**
 * Role of a user inside an organisation. Mirrors `MEMBERSHIP_ROLES` in `packages/db` (the
 * Postgres enum `membership_role`); keep the two lists identical.
 */
export const MEMBERSHIP_ROLES = ['owner', 'admin', 'member'] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];
export const membershipRoleSchema = z.enum(MEMBERSHIP_ROLES);

/** The authenticated user as returned by `GET /v1/auth/me`. */
export interface UserDto {
  id: Uuid;
  email: string;
  createdAt: string;
}

/** `{ id, email }` only, as returned by register and login. */
export type AuthUserDto = Pick<UserDto, 'id' | 'email'>;

/** One organisation the user belongs to, with their role in it. */
export interface OrgSummaryDto {
  id: Uuid;
  name: string;
  role: MembershipRole;
}

/** `GET /v1/auth/me` response. */
export interface MeDto {
  user: UserDto;
  orgs: OrgSummaryDto[];
}

/** `POST /v1/auth/register` 201 response (the session cookie travels in `Set-Cookie`). */
export interface RegisterResponseDto {
  user: AuthUserDto;
  org: Pick<OrgSummaryDto, 'id' | 'name'>;
}

/** `POST /v1/auth/login` 200 response. */
export interface LoginResponseDto {
  user: AuthUserDto;
}
