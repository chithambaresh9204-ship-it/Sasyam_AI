import { db } from '@/lib/db';

export async function isAccountOwnerEligible(
  farmerId: string,
  phone: string,
  email: string
): Promise<boolean> {
  const owned = await db.get<{ count: number }>(
    'SELECT count(*) as count FROM fields WHERE farmer_id = ?',
    [farmerId]
  );
  if ((owned?.count ?? 0) > 0) {
    return true;
  }

  const membership = await db.get<{ id: string }>(
    `SELECT id FROM field_memberships
     WHERE status = 'ACTIVE'
       AND (member_phone = ? OR (member_email IS NOT NULL AND LOWER(member_email) = LOWER(?)))
     LIMIT 1`,
    [phone, email]
  );
  return !membership;
}
