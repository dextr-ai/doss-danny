import { AxiosError } from 'axios';
import logger from '../../utils/logger';
import { CloudbedsAPIError } from '../errors';
import { CloudbedsApiEnvelope } from '../types';

/**
 * Extracts a typed payload from a Cloudbeds envelope, throwing
 * `CloudbedsAPIError` when `success !== true`.
 */
export function unwrapCloudbedsEnvelope<T>(
  envelope: CloudbedsApiEnvelope<T> | undefined,
  endpoint: string,
  status: number,
): T {
  if (!envelope) {
    throw new CloudbedsAPIError(
      `Cloudbeds ${endpoint} returned an empty response`,
      status,
    );
  }
  if (envelope.success !== true) {
    const msg = envelope.message || `Cloudbeds ${endpoint} reported failure`;
    throw new CloudbedsAPIError(msg, status);
  }
  if (envelope.data === undefined) {
    throw new CloudbedsAPIError(
      `Cloudbeds ${endpoint} returned success with no data`,
      status,
    );
  }
  return envelope.data;
}

/** Logs a failed Cloudbeds request and throws it as a `CloudbedsAPIError`. */
export function throwCloudbedsAxiosError(
  error: unknown,
  endpoint: string,
): never {
  const axiosErr = error as AxiosError<CloudbedsApiEnvelope<unknown>>;
  const response = axiosErr.response;

  if (!response) {
    logger.error('Cloudbeds network error', {
      endpoint,
      message: (error as Error).message,
    });
    throw new CloudbedsAPIError(
      `Network error connecting to Cloudbeds ${endpoint}: ${(error as Error).message}`,
      500,
    );
  }

  const data = response.data;
  const upstreamMessage = data?.message || axiosErr.message;

  logger.error('Cloudbeds API error response', {
    endpoint,
    status: response.status,
    message: upstreamMessage,
    errorCode: data?.errorCode,
  });

  throw new CloudbedsAPIError(
    `Cloudbeds ${endpoint} failed: ${upstreamMessage}`,
    response.status,
  );
}
