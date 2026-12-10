import { CloudbedsAPIError } from './CloudbedsAPIError';

/**
 * postReservation answered with an explicit `success: false`: Cloudbeds refused
 * the reservation, so none was created. An empty or malformed answer is a plain
 * CloudbedsAPIError instead, because the reservation may still exist.
 */
export class CloudbedsReservationRefusedError extends CloudbedsAPIError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'CloudbedsReservationRefusedError';
    Object.setPrototypeOf(this, CloudbedsReservationRefusedError.prototype);
  }
}
