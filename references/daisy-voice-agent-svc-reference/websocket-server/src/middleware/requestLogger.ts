import { NextFunction, Request, RequestHandler, Response } from 'express';
import { isMewsIntegrationWebhookPayload } from '../mews/utils/integrationWebhook';
import logger from '../utils/logger';
import { getRequestContext } from '../utils/requestContext';

const MAX_BODY_LOG_LENGTH = 2048;

// List of URL patterns to exclude from logging
const EXCLUDED_URLS: (string | RegExp)[] = [
  '/health',
  '/public-url',
  '/favicon.ico',
];

// Endpoints whose request body carries card data or a one-time code. The body
// is replaced rather than truncated: a 2048-char truncation would still
// include a PAN.
const SENSITIVE_BODY_URLS: (string | RegExp)[] = [
  /\/opera\/card-token/i,
  /\/reservation\/card\b/i,
  /\/shift4\/card-token/i,
  /\/mews\/card-token/i,
  /\/cloudbeds\/card-token/i,
  /\/authorizenet\/card-token/i,
  // One-time codes read back, and the caller's name and booking.
  /\/guest-verification\//i,
  // The caller's name, and the last name and check-out date of a booking.
  /\/lockbox-code\/by-name/i,
  // A guest's emergency, which can name them and their health.
  /\/escalation\/emergency-phone-alert/i,
  // The caller's name and booking, and a note or a new phone number and email.
  /\/reservation\/note\b/i,
  /\/reservation\/guest-contact\b/i,
  // Passwords: sign-in, sign-up, user create/update, and the new password Core sends
  // (CS-0429: /auth/login bodies were logged with the plaintext password).
  /^\/auth\/+(login|signup)\/?$/i,
  /^\/user(\/|$)/i,
  // A hotel's configuration: its Twilio auth token, Slack bot token and PMS OAuth secret.
  /^\/api\/+hotel\/+[^/]+\/+configuration\/?$/i,
];

// The Mews Integration webhook is authenticated only by `?Token=` in its URL,
// and its body carries the hotel's access token. The General Webhook shares
// the path, and its body is still logged. Urgent-alert press-1 links carry
// `?token=`.
const URL_TOKEN = /([?&]token=)[^&#]*/gi;
const MEWS_WEBHOOK_PATH = /^\/webhooks\/+mews\/?$/i;

// Endpoints whose request and response bodies are never logged: the guest logs endpoints
// answer with guest data (transcripts, phone numbers). Express routes paths case-insensitively
// and lets a mount point end in an extra slash (/api//guest-logs), so the patterns allow both.
const SENSITIVE_EXCHANGE_URLS: RegExp[] = [
  /^\/api\/+guest-logs(\/|$)/i,
  /^\/api\/+guest-conversations(\/|$)/i,
  /^\/api\/+guest-escalations(\/|$)/i,
];

// Responses of the routers that mounted neverLogBodies.
const responsesNeverLogged = new WeakSet<Response>();

/**
 * For a router whose answers carry guest data: once a request reaches it, the response body is
 * never logged, however the request target was spelled. SENSITIVE_EXCHANGE_URLS still has to
 * name the router's path: the request is logged before any router runs.
 */
export const neverLogBodies: RequestHandler = (_req, res, next) => {
  responsesNeverLogged.add(res);
  next();
};

function hasSensitiveExchange(path: string): boolean {
  return SENSITIVE_EXCHANGE_URLS.some((pattern) => pattern.test(path));
}

function hasSensitiveBody(path: string, body: unknown): boolean {
  return (
    hasSensitiveExchange(path) ||
    (MEWS_WEBHOOK_PATH.test(path) && isMewsIntegrationWebhookPayload(body)) ||
    SENSITIVE_BODY_URLS.some((pattern) =>
      typeof pattern === 'string' ? path === pattern : pattern.test(path),
    )
  );
}

function redactUrl(url: string): string {
  return url.replace(URL_TOKEN, '$1[REDACTED]');
}

function redactQuery(query: Request['query']): Request['query'] | undefined {
  if (!Object.keys(query).length) return undefined;
  return Object.fromEntries(
    Object.entries(query).map(([key, value]) => [
      key,
      key.toLowerCase() === 'token' ? '[REDACTED]' : value,
    ]),
  ) as Request['query'];
}

function isExcluded(url: string): boolean {
  return EXCLUDED_URLS.some((pattern) => {
    if (typeof pattern === 'string') {
      return url === pattern;
    } else if (pattern instanceof RegExp) {
      return pattern.test(url);
    }
    return false;
  });
}

function truncateBody(body: any): string | undefined {
  if (body === undefined || body === null) return undefined;
  try {
    const str = typeof body === 'string' ? body : JSON.stringify(body);
    if (str.length > MAX_BODY_LOG_LENGTH) {
      return str.substring(0, MAX_BODY_LOG_LENGTH) + '...[truncated]';
    }
    return str;
  } catch {
    return '[unserializable]';
  }
}

export const requestLogger = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (isExcluded(req.url)) {
    return next();
  }

  const context = getRequestContext();
  const requestId = context?.requestId || (req as any).requestId || 'unknown';
  const startTime = Date.now();
  // The pathname Express routes on. req.url also holds the query, and the scheme and host of an
  // absolute-form target (GET http://host/api/...), which Express routes like the plain path.
  const routedPath = req.path;

  logger.info('Incoming Request', {
    requestId,
    method: req.method,
    url: redactUrl(req.url),
    params: redactQuery(req.query),
    body: hasSensitiveBody(routedPath, req.body)
      ? '[REDACTED]'
      : truncateBody(req.body),
    host: req.hostname,
    ip: req.ip,
    protocol: req.protocol,
  });

  // Intercept res.json and res.send to capture the response body before it is flushed.
  // By the time res.on('finish') fires the socket is already drained, so we must
  // capture the body here and stash it on the response object.
  let responseBody: string | undefined;
  const redactResponse = hasSensitiveExchange(routedPath);
  const captureBody = (body: any) =>
    redactResponse || responsesNeverLogged.has(res)
      ? '[REDACTED]'
      : truncateBody(body);

  const originalJson = res.json.bind(res);
  res.json = (body: any) => {
    responseBody = captureBody(body);
    return originalJson(body);
  };

  const originalSend = res.send.bind(res);
  res.send = (body: any) => {
    // Only capture if res.json hasn't already set it (to avoid double capture)
    if (responseBody === undefined) {
      responseBody = captureBody(body);
    }
    return originalSend(body);
  };

  // Log the completed response with timing and captured body
  res.on('finish', () => {
    const responseTime = Date.now() - startTime;
    logger.info('Outgoing Response', {
      requestId,
      method: req.method,
      url: redactUrl(req.url),
      statusCode: res.statusCode,
      responseTime,
      body: responseBody,
    });
  });

  next();
};
