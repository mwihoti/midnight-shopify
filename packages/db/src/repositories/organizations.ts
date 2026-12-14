/**
 * Organisations repository (M1). Everything runs under a `UserScope`: the verified user's
 * organisations and their role in each. Roles are derived here, explicitly, from `memberships` and
 * `organizations.owner_id` - the same two sources the RLS manager policies consult - so the API's
 * authorisation decision and the database backstop can never disagree.
 *
 * `role` semantics: `owner` when the user is `organizations.owner_id` OR holds an `owner`
 * membership; otherwise the membership role (`admin` | `member`). Managers (`owner` | `admin`) may
 * create and edit stores (drizzle/0003 `stores_org_manager_*`).
 */
import { and, asc, eq, sql } from 'drizzle-orm';

import type { UserScope } from '../client.js';
import { type MEMBERSHIP_ROLES, memberships, organizations } from '../schema/index.js';

export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];
export type ManagerRole = Exclude<MembershipRole, 'member'>;

export interface OrganizationForUser {
  id: string;
  name: string;
  role: MembershipRole;
  /** `organizations.owner_id = user` (the account that created it), regardless of membership row. */
  isOwner: boolean;
}

/** `'owner'` when the user is owner_id or an owner member, otherwise the membership role. */
export function roleExpression(userId: string) {
  return sql<MembershipRole>`CASE WHEN ${organizations.ownerId} = ${userId} THEN 'owner' ELSE ${memberships.role}::text END`;
}

export function isManagerRole(role: MembershipRole | null | undefined): role is ManagerRole {
  return role === 'owner' || role === 'admin';
}

async function selectForUser(scope: UserScope, orgId?: string): Promise<OrganizationForUser[]> {
  // Membership row OR owner_id: an organisation creator is never locked out before their owner
  // membership exists (mirrors veilcommerce_current_user_managed_org_ids() in drizzle/0003).
  const visible = sql`(${memberships.id} IS NOT NULL OR ${organizations.ownerId} = ${scope.userId})`;
  const where = orgId === undefined ? visible : and(visible, eq(organizations.id, orgId));
  const rows = await scope.tx
    .select({
      id: organizations.id,
      name: organizations.name,
      role: roleExpression(scope.userId),
      ownerId: organizations.ownerId,
    })
    .from(organizations)
    .leftJoin(
      memberships,
      sql`${memberships.orgId} = ${organizations.id} AND ${memberships.userId} = ${scope.userId}`,
    )
    .where(where)
    .orderBy(asc(organizations.createdAt));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    isOwner: row.ownerId === scope.userId,
  }));
}

export const organizationsRepository = {
  /** Every organisation the scoped user belongs to (or owns), with their role. */
  async listForUser(scope: UserScope): Promise<OrganizationForUser[]> {
    return selectForUser(scope);
  },

  /** The scoped user's role in `orgId`, or null when they are not a member (or it does not exist). */
  async membershipRole(scope: UserScope, orgId: string): Promise<MembershipRole | null> {
    const rows = await selectForUser(scope, orgId);
    return rows[0]?.role ?? null;
  },

  /** `'owner' | 'admin'` when the scoped user may manage `orgId`'s stores, else null. */
  async managerRole(scope: UserScope, orgId: string): Promise<ManagerRole | null> {
    const role = await organizationsRepository.membershipRole(scope, orgId);
    return isManagerRole(role) ? role : null;
  },
} as const;
