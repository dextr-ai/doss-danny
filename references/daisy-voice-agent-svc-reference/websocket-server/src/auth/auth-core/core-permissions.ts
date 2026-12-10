/**
 * True when Core JWT claims.permissions includes "admin" (system admin).
 * @example
 * coreClaimsIncludeAdmin({ permissions: ['admin'] }) => true
 * coreClaimsIncludeAdmin({ permissions: ['read'] }) => false
 */
export function coreClaimsIncludeAdmin(
  claims: Record<string, unknown>,
): boolean {
  const permissions = claims.permissions;
  return Array.isArray(permissions) && permissions.includes('admin');
}

/**
 * The Core JWT's `permissions` claim, strings only.
 * @example
 * corePermissions({ permissions: ['conversations:send', 3] }) => ['conversations:send']
 * corePermissions({}) => []
 */
export function corePermissions(claims: Record<string, unknown>): string[] {
  const permissions = claims.permissions;
  return Array.isArray(permissions)
    ? permissions.filter((p): p is string => typeof p === 'string')
    : [];
}
