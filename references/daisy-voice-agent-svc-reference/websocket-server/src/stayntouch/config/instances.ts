/**
 * Stayntouch regional instance registry.
 *
 * Each Stayntouch hotel lives on exactly one instance (US1, US2, EU1, …).
 * The Connect API base URL and OAuth auth URL differ per instance but are
 * published constants — identical across dev / staging / production.
 */

export interface StayntouchInstance {
  baseUrl: string;
  authUrl: string;
}

export const STAYNTOUCH_INSTANCES: Record<string, StayntouchInstance> = {
  us1: {
    baseUrl: 'https://api.stayntouch.com/connect',
    authUrl: 'https://auth.stayntouch.com',
  },
  us2: {
    baseUrl: 'https://api.us.stayntouch.com/connect',
    authUrl: 'https://auth.us.stayntouch.com',
  },
  eu1: {
    baseUrl: 'https://api.eu.stayntouch.com/connect',
    authUrl: 'https://auth.eu.stayntouch.com',
  },
};
