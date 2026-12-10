import config from '../../config';
import logger from '../../utils/logger';
import { StayntouchConfigurationError } from '../errors';
import { STAYNTOUCH_INSTANCES, StayntouchInstance } from './instances';

/**
 * Resolves the Stayntouch Connect API + Auth URLs for a hotel.
 *
 * - When `instanceKey` is provided (e.g. `"eu1"`), returns the matching entry
 *   from the static instance registry and throws if the key is unknown.
 * - When `instanceKey` is absent/undefined, falls back to the legacy global
 *   env vars `STAYNTOUCH_BASE_URL` / `STAYNTOUCH_AUTH_URL`.
 */
export function resolveStayntouchUrls(
  instanceKey: string | undefined,
): StayntouchInstance {
  if (instanceKey) {
    const instance = STAYNTOUCH_INSTANCES[instanceKey.toLowerCase()];
    if (!instance) {
      throw new StayntouchConfigurationError(
        `Unknown Stayntouch instance "${instanceKey}". ` +
          `Known instances: ${Object.keys(STAYNTOUCH_INSTANCES).join(', ')}`,
      );
    }
    logger.debug('resolveStayntouchUrls: resolved instance from config', {
      instanceKey: instanceKey.toLowerCase(),
      baseUrl: instance.baseUrl,
    });
    return instance;
  }

  logger.debug(
    'resolveStayntouchUrls: no instanceKey — falling back to env vars',
  );
  return {
    baseUrl: config.STAYNTOUCH_BASE_URL,
    authUrl: config.STAYNTOUCH_AUTH_URL,
  };
}
