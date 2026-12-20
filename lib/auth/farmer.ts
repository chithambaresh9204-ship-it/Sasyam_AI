import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { authService, FarmerProfile } from '@/lib/auth/service';

/**
 * Determines whether unauthenticated demo fallback (`farmer_sethu`) is allowed.
 * Always returns false in production regardless of REQUIRE_AUTH or ENABLE_DEMO_ACCOUNT.
 */
export function isDemoAuthFallbackAllowed(): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return process.env.REQUIRE_AUTH !== 'true' && process.env.ENABLE_DEMO_ACCOUNT !== 'false';
}

/**
 * Strictly validates an explicit session cookie or Bearer token WITHOUT demo fallback.
 * Used by sensitive actions such as sending real test emails so unauthenticated requests
 * never fall back to the seeded demo farmer in local development.
 */
export async function getStrictlyAuthenticatedFarmer(req: NextRequest): Promise<FarmerProfile | null> {
  const cookieToken = req.cookies.get('sasyam_session')?.value;
  const authHeader = req.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;
  const token = cookieToken || bearerToken;
  if (!token) {
    return null;
  }

  return authService.validateSession(token);
}

/**
 * Resolves the authenticated farmer from session cookie or Bearer token,
 * failing closed in production and allowing explicit non-production demo fallback only.
 */
export async function getAuthenticatedFarmer(req: NextRequest): Promise<FarmerProfile | null> {
  const strictFarmer = await getStrictlyAuthenticatedFarmer(req);
  if (strictFarmer) {
    return strictFarmer;
  }

  if (isDemoAuthFallbackAllowed()) {
    const demo = await db.get<any>('SELECT * FROM farmers WHERE username = ?', ['farmer_sethu']);
    if (demo) {
      return {
        id: demo.id,
        username: demo.username,
        phone: demo.phone,
        email: demo.email,
        name: demo.name,
        registeredFieldsCount: 0,
      };
    }
  }

  return null;
}
