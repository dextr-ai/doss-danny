import { RequestHandler } from 'express';
import { coreClaimsIncludeAdmin } from '../auth/auth-core/core-permissions';
import { validateCoreJwt } from '../auth/auth-core/validate-core-jwt';
import { UserRole } from '../models/User';
import { AuthenticatedRequest } from '../types/customRequest';
import logger from '../utils/logger';

/**
 * Accepts only a Core-signed JWT whose global `permissions` includes "admin".
 * Unlike authMiddleware there is no fallback: legacy Daisy JWTs and API keys are refused,
 * even for SUPERADMIN.
 * @example
 * router.patch('/user/password', requireCoreAdmin, handler)
 */
export const requireCoreAdmin: RequestHandler = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : '';
  if (token === '') {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }

  let coreAuth: Awaited<ReturnType<typeof validateCoreJwt>>;
  try {
    coreAuth = await validateCoreJwt(token);
  } catch (error) {
    logger.error(`requireCoreAdmin: Core JWT validation threw: ${error}`);
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  if (!coreAuth.ok) {
    logger.warn('requireCoreAdmin: rejected non-Core or invalid token', {
      error: coreAuth.error,
      method: req.method,
      path: req.originalUrl,
    });
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  if (!coreClaimsIncludeAdmin(coreAuth.claims)) {
    logger.warn('requireCoreAdmin: Core JWT lacks admin permission', {
      email: coreAuth.email,
      method: req.method,
      path: req.originalUrl,
    });
    res
      .status(403)
      .json({ error: 'You do not have the access to perform this action' });
    return;
  }

  (req as AuthenticatedRequest).user = {
    id: coreAuth.email,
    username: coreAuth.email,
    role: UserRole.SUPERADMIN,
  };
  next();
};
