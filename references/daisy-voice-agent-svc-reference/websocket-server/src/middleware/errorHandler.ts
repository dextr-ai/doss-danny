import { ErrorRequestHandler, RequestHandler } from 'express';
import { BaseError } from '../errors/BaseError';
import logger from '../utils/logger';
import { getRequestContext } from '../utils/requestContext';

// Respond directly for unmatched routes — skip the error pipeline so bot/scanner
// traffic and typos don't get logged at error level via BaseError's constructor.
export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    message: `Route ${req.method} ${req.originalUrl} not found`,
    statusCode: 404,
  });
};

const scalar = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? value : undefined;

/**
 * Winston writes every field an error carries to the log, and errors carry what
 * their source attached: body-parser the raw request body, HTTP clients the
 * request config, headers and response. Only these fields are passed on.
 */
function summarizeError(err: unknown) {
  if (typeof err !== 'object' || err === null) return { message: String(err) };
  const { name, message, stack, code, type, status, statusCode, expose } =
    err as Record<string, unknown>;
  const { response } = err as { response?: { status?: unknown } | null };
  const summary = {
    name: scalar(name),
    code: scalar(code),
    type: scalar(type),
    status: scalar(status ?? statusCode ?? response?.status),
  };
  // A SyntaxError quotes part of the text it could not parse in its message and
  // stack, and body-parser's errors (http-errors tagged with a `type`) are about
  // the request body, so neither is logged for them.
  const isBodyParserError =
    typeof type === 'string' && typeof expose === 'boolean';
  if (isBodyParserError || name === 'SyntaxError') return summary;
  return { ...summary, message: scalar(message), stack: scalar(stack) };
}

export const globalErrorHandler: ErrorRequestHandler = (
  err,
  req,
  res,
  next,
) => {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof BaseError) {
    res.status(err.statusCode).json(err.toJSON());
    return;
  }

  logger.error('Unhandled error', {
    error: summarizeError(err),
    requestId: getRequestContext()?.requestId,
    method: req.method,
    path: req.path,
    contentType: req.headers['content-type'],
    contentLength: req.headers['content-length'],
  });

  const isProd = process.env.NODE_ENV === 'production';
  res.status(500).json({
    message: 'Internal Server Error',
    statusCode: 500,
    ...(isProd ? {} : { stack: (err as Error)?.stack }),
  });
};
