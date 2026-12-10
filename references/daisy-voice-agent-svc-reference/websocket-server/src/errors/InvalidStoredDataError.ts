import { BaseError } from './BaseError';

/**
 * InvalidStoredDataError - A value read back from the database is malformed
 * HTTP Status Code: 500 Internal Server Error
 */
export class InvalidStoredDataError extends BaseError {
  constructor(message: string) {
    super(message);
    this.statusCode = 500;

    // This is needed because TypeScript's extending of built-in classes
    Object.setPrototypeOf(this, InvalidStoredDataError.prototype);
  }
}
