/**
 * Sasyam AI - Authentication & Session Management Service (Section 1)
 */
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { db } from '../db';
import { signJwt, verifyJwt } from './jwt';

declare global {
  // eslint-disable-next-line no-var
  var __sasyam_revoked_tokens__: Set<string> | undefined;
  // eslint-disable-next-line no-var
  var __sasyam_revoked_farmers_before__: Map<string, number> | undefined;
}

const revokedTokens =
  global.__sasyam_revoked_tokens__ || (global.__sasyam_revoked_tokens__ = new Set<string>());
const revokedFarmersBefore =
  global.__sasyam_revoked_farmers_before__ ||
  (global.__sasyam_revoked_farmers_before__ = new Map<string, number>());

function hashTokenForStorage(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export interface SignupParams {
  username: string;
  phone: string;
  email: string;
  password: string;
  confirmPassword: string;
  name?: string;
}

export interface LoginParams {
  identifier: string; // username or phone
  password: string;
}

export interface FarmerProfile {
  id: string;
  username: string;
  phone: string;
  email: string;
  name: string;
  registeredFieldsCount: number;
}

export class AuthService {
  // Regex rules from Section 1.3
  private usernameRegex = /^[a-zA-Z0-9_]{3,20}$/;
  private emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  private phoneDigitsRegex = /^\d{10}$/;

  /**
   * Section 1.3: Sign up
   */
  async signup(params: SignupParams): Promise<{ farmer: FarmerProfile; prefillUsername: string }> {
    const { username, phone, email, password, confirmPassword, name } = params;

    // 1. Username validation: 3-20 chars, alphanumeric + underscore
    if (!username || !this.usernameRegex.test(username.trim())) {
      throw new Error('Username must be 3–20 characters and contain only letters, numbers, and underscores');
    }
    const cleanUsername = username.trim().toLowerCase();

    // 2. Phone validation: exactly 10 digits, numeric sanitization, stored with +91 prefix
    const sanitizedDigits = (phone || '').replace(/\D/g, '');
    const tenDigits = sanitizedDigits.length === 12 && sanitizedDigits.startsWith('91') 
      ? sanitizedDigits.substring(2) 
      : sanitizedDigits;

    if (!this.phoneDigitsRegex.test(tenDigits)) {
      throw new Error('Phone number must be exactly 10 numeric digits');
    }
    const normalizedPhone = `+91${tenDigits}`;

    // 3. Email validation
    if (!email || !this.emailRegex.test(email.trim())) {
      throw new Error('Valid email address is required');
    }
    const cleanEmail = email.trim().toLowerCase();

    // 4. Password validation: min 8 chars
    if (!password || password.length < 8) {
      throw new Error('Password must be at least 8 characters in length');
    }

    // 5. Server-side confirmPassword check
    if (password !== confirmPassword) {
      throw new Error('Passwords do not match');
    }

    // 6. Uniqueness checks
    const existingUser = await db.get<{ id: string }>(
      'SELECT id FROM farmers WHERE username = ? OR phone = ? OR email = ?',
      [cleanUsername, normalizedPhone, cleanEmail]
    );

    if (existingUser) {
      throw new Error('Account with this username, phone number, or email already exists');
    }

    // 7. Hash password before storage — never stored or logged in plain text
    const passwordHash = await bcrypt.hash(password, 10);
    const farmerId = `farmer_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const displayName = (name && name.trim()) || cleanUsername;

    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [farmerId, cleanUsername, normalizedPhone, cleanEmail, passwordHash, displayName]
    );

    return {
      farmer: {
        id: farmerId,
        username: cleanUsername,
        phone: normalizedPhone,
        email: cleanEmail,
        name: displayName,
        registeredFieldsCount: 0,
      },
      prefillUsername: cleanUsername,
    };
  }

  /**
   * Section 1.4: Login with Rate-Limiting & Credential Verification
   */
  async login(params: LoginParams): Promise<{ token: string; farmer: FarmerProfile; expiresAt: string }> {
    const { identifier, password } = params;

    if (!identifier || !password) {
      throw new Error('Invalid credentials');
    }

    const cleanId = identifier.trim().toLowerCase();

    // Check rate limit (Section 1.4)
    const hasRateLimitRecord = await this.checkRateLimit(cleanId);

    // Normalize identifier: check if phone or username
    const digitsOnly = cleanId.replace(/\D/g, '');
    const phoneVariant = digitsOnly.length === 10 ? `+91${digitsOnly}` : digitsOnly.length === 12 && digitsOnly.startsWith('91') ? `+${digitsOnly}` : null;

    let farmer: any = null;
    if (phoneVariant) {
      farmer = await db.get<any>(
        'SELECT * FROM farmers WHERE phone = ? OR username = ?',
        [phoneVariant, cleanId]
      );
    } else {
      farmer = await db.get<any>(
        'SELECT * FROM farmers WHERE username = ? OR email = ?',
        [cleanId, cleanId]
      );
    }

    // Generic "invalid credentials" message — never reveal whether username/phone or password was wrong
    if (!farmer) {
      await this.recordFailedAttempt(cleanId);
      throw new Error('Invalid credentials');
    }

    const passwordMatch = await bcrypt.compare(password, farmer.password_hash);
    if (!passwordMatch) {
      await this.recordFailedAttempt(cleanId);
      throw new Error('Invalid credentials');
    }

    // Issue signed JWT session token (Section 1.6) for zero-DB-lookup fast verification
    const { token, expiresAt } = signJwt({
      sub: farmer.id,
      username: farmer.username,
      phone: farmer.phone,
      email: farmer.email,
      name: farmer.name,
    });
    const tokenKey = hashTokenForStorage(token);

    const [, fieldsCount] = await Promise.all([
      db.run(
        `INSERT INTO sessions (token, farmer_id, expires_at, created_at)
         VALUES (?, ?, ?, datetime('now'))`,
        [tokenKey, farmer.id, expiresAt]
      ),
      db.get<{ count: number }>(
        'SELECT count(*) as count FROM fields WHERE farmer_id = ?',
        [farmer.id]
      ),
      hasRateLimitRecord ? this.resetRateLimit(cleanId) : Promise.resolve(),
    ]);

    return {
      token,
      expiresAt,
      farmer: {
        id: farmer.id,
        username: farmer.username,
        phone: farmer.phone,
        email: farmer.email,
        name: farmer.name,
        registeredFieldsCount: fieldsCount?.count || 0,
      },
    };
  }

  /**
   * Section 1.5: Forgot password
   */
  async forgotPassword(lookup: string): Promise<{ success: boolean; message: string }> {
    const cleanLookup = lookup.trim().toLowerCase();
    const digits = cleanLookup.replace(/\D/g, '');
    const phoneVariant = digits.length === 10 ? `+91${digits}` : null;

    let farmer: any = null;
    if (phoneVariant) {
      farmer = await db.get<any>('SELECT id, phone, email FROM farmers WHERE phone = ?', [phoneVariant]);
    } else {
      farmer = await db.get<any>('SELECT id, phone, email FROM farmers WHERE email = ? OR username = ?', [cleanLookup, cleanLookup]);
    }

    if (farmer) {
      // Issue time-limited reset token (15 mins)
      const resetToken = crypto.randomBytes(24).toString('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      await db.run(
        `INSERT INTO password_resets (token, farmer_id, expires_at, used, created_at)
         VALUES (?, ?, ?, 0, datetime('now'))`,
        [resetToken, farmer.id, expiresAt]
      );

      // Section 1.5: Sent out-of-band (SMS/email) — the endpoint NEVER returns the token directly in the API response
      console.log(`[AUTH OUT-OF-BAND] Password reset token issued for farmer ${farmer.id}: ${resetToken} (expires in 15m)`);
    }

    // Always return generic confirmation to prevent user enumeration
    return {
      success: true,
      message: 'If an account exists with the provided phone or email, password reset instructions have been sent.',
    };
  }

  /**
   * Reset Password with valid token
   * Invalidates all existing sessions once password is changed (Section 1.5)
   */
  async resetPassword(token: string, newPassword: string, confirmPassword: string): Promise<void> {
    if (!token || !newPassword || newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters');
    }
    if (newPassword !== confirmPassword) {
      throw new Error('Passwords do not match');
    }

    const reset = await db.get<any>(
      `SELECT * FROM password_resets 
       WHERE token = ? AND used = 0 AND datetime(expires_at) > datetime('now')`,
      [token]
    );

    if (!reset) {
      throw new Error('Invalid or expired password reset token');
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    // Update farmer password
    await db.run(
      `UPDATE farmers SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`,
      [passwordHash, reset.farmer_id]
    );

    // Mark reset token used
    await db.run('UPDATE password_resets SET used = 1 WHERE token = ?', [token]);

    // Section 1.5: Invalidate ALL existing sessions for that account once the password changes
    revokedFarmersBefore.set(reset.farmer_id, Math.floor(Date.now() / 1000));
    await db.run('DELETE FROM sessions WHERE farmer_id = ?', [reset.farmer_id]);
  }

  /**
   * Section 1.6: Logout invalidates the token server-side (session store)
   */
  async logout(token: string): Promise<void> {
    if (token) {
      const tokenKey = hashTokenForStorage(token);
      revokedTokens.add(tokenKey);
      await db.run('DELETE FROM sessions WHERE token = ? OR token = ?', [token, tokenKey]);
    }
  }

  /**
   * Section 1.6: Session validation
   * Fast-path: verifies HS256 JWT in memory with 0 DB round-trips.
   * Fallback: validates legacy opaque tokens against the sessions table.
   */
  async validateSession(token: string): Promise<FarmerProfile | null> {
    if (!token) return null;

    const jwtPayload = verifyJwt(token);
    if (jwtPayload) {
      const tokenKey = hashTokenForStorage(token);
      if (revokedTokens.has(tokenKey)) {
        return null;
      }
      const revokedBeforeSec = revokedFarmersBefore.get(jwtPayload.sub);
      if (revokedBeforeSec && jwtPayload.iat <= revokedBeforeSec) {
        return null;
      }
      return {
        id: jwtPayload.sub,
        username: jwtPayload.username,
        phone: jwtPayload.phone,
        email: jwtPayload.email,
        name: jwtPayload.name,
        registeredFieldsCount: 0,
      };
    }

    const session = await db.get<any>(
      `SELECT s.farmer_id, s.expires_at, f.username, f.phone, f.email, f.name 
       FROM sessions s
       JOIN farmers f ON s.farmer_id = f.id
       WHERE s.token = ?`,
      [token]
    );

    if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
      return null;
    }

    const count = await db.get<{ count: number }>(
      'SELECT count(*) as count FROM fields WHERE farmer_id = ?',
      [session.farmer_id]
    );

    return {
      id: session.farmer_id,
      username: session.username,
      phone: session.phone,
      email: session.email,
      name: session.name,
      registeredFieldsCount: count?.count || 0,
    };
  }

  // Rate Limiting Helpers (Section 1.4)
  private async checkRateLimit(identifier: string): Promise<boolean> {
    const record = await db.get<any>(
      'SELECT * FROM auth_rate_limits WHERE identifier = ?',
      [identifier]
    );

    if (record && record.locked_until) {
      if (new Date(record.locked_until).getTime() > Date.now()) {
        const remainingMinutes = Math.ceil((new Date(record.locked_until).getTime() - Date.now()) / 60000);
        throw new Error(`Too many failed login attempts. Account temporarily locked. Try again in ${remainingMinutes} minute(s).`);
      }
    }
    return Boolean(record);
  }

  private async recordFailedAttempt(identifier: string): Promise<void> {
    const nowIso = new Date().toISOString();
    const record = await db.get<any>(
      'SELECT * FROM auth_rate_limits WHERE identifier = ?',
      [identifier]
    );

    const attempts = (record?.failed_attempts || 0) + 1;
    let lockedUntil: string | null = null;

    // Lock after 5 failed attempts for 15 minutes
    if (attempts >= 5) {
      lockedUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    }

    await db.run(
      `INSERT INTO auth_rate_limits (identifier, failed_attempts, last_attempt_at, locked_until)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(identifier) DO UPDATE SET
         failed_attempts = excluded.failed_attempts,
         last_attempt_at = excluded.last_attempt_at,
         locked_until = excluded.locked_until`,
      [identifier, attempts, nowIso, lockedUntil]
    );
  }

  private async resetRateLimit(identifier: string): Promise<void> {
    await db.run('DELETE FROM auth_rate_limits WHERE identifier = ?', [identifier]);
  }
}

export const authService = new AuthService();

