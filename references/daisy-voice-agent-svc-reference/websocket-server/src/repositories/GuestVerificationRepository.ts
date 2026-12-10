import { GuestVerification } from '../models/GuestVerification';
import { BaseRepository } from './BaseRepository';

type HotelFilter = { hotel_id: string };
type SentFilter = HotelFilter &
  ({ reservation_id: string } | { session_id: string });

export class GuestVerificationRepository extends BaseRepository {
  private tableName = 'guest_verifications';

  async create(
    verification: Pick<
      GuestVerification,
      | 'id'
      | 'hotel_id'
      | 'session_id'
      | 'reservation_id'
      | 'purpose'
      | 'code_hash'
      | 'attempts'
      | 'expires_at'
      | 'created_at'
    >,
  ): Promise<void> {
    await this.db(this.tableName).insert(verification);
  }

  async findForHotel(
    id: string,
    hotelId: string,
  ): Promise<GuestVerification | null> {
    const row = await this.db(this.tableName)
      .where({ id, hotel_id: hotelId })
      .first();
    return row ?? null;
  }

  /** The call's checks for one reservation, sent since `since`, that weren't passed. */
  async findUnverifiedSince(
    filter: HotelFilter & { session_id: string; reservation_id: string },
    since: Date,
  ): Promise<GuestVerification[]> {
    return this.db(this.tableName)
      .where(filter)
      .whereNull('verified_at')
      .andWhere('created_at', '>=', since);
  }

  /** Codes sent since `since`, for one reservation or on one call. */
  async countSentSince(filter: SentFilter, since: Date): Promise<number> {
    const [row] = await this.db(this.tableName)
      .where(filter)
      .andWhere('created_at', '>=', since)
      .count<{ n: string | number }[]>('* as n');
    return Number(row?.n ?? 0);
  }

  /** Whether a check sent since `since` (for one reservation or on one call) ran out of tries. */
  async hasFailedSince(
    filter: SentFilter,
    maxAttempts: number,
    since: Date,
  ): Promise<boolean> {
    const row = await this.db(this.tableName)
      .where(filter)
      .whereNull('verified_at')
      .andWhere('attempts', '>=', maxAttempts)
      .andWhere('created_at', '>=', since)
      .first('id');
    return Boolean(row);
  }

  /**
   * Counts one wrong code, unless the check is already passed or out of
   * tries. True when it was counted.
   */
  async addWrongAttempt(id: string, maxAttempts: number): Promise<boolean> {
    const updated = await this.db(this.tableName)
      .where({ id })
      .whereNull('verified_at')
      .andWhere('attempts', '<', maxAttempts)
      .increment('attempts', 1);
    return updated > 0;
  }

  /** Marks the check passed, unless it already is or is out of tries. True when it was marked. */
  async markVerified(
    id: string,
    verifiedAt: Date,
    maxAttempts: number,
  ): Promise<boolean> {
    const updated = await this.db(this.tableName)
      .where({ id })
      .whereNull('verified_at')
      .andWhere('attempts', '<', maxAttempts)
      .update({ verified_at: verifiedAt });
    return updated > 0;
  }

  /** Ends checks whose code never reached the guest. */
  async expire(ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.db(this.tableName).whereIn('id', ids).update({ expires_at: at });
  }

  /**
   * Ends the call's open checks for one reservation that are older than
   * `keep` once its code went out, including one a parallel request created
   * after this request read them. Newer ones are left alone, so when two
   * sends overlap, the newest code survives.
   */
  async expireOpenOlderThan(
    filter: HotelFilter & { session_id: string; reservation_id: string },
    keep: Pick<GuestVerification, 'id' | 'created_at'>,
    at: Date,
  ): Promise<void> {
    await this.db(this.tableName)
      .where(filter)
      .whereNull('verified_at')
      .whereNot('id', keep.id)
      .andWhere('expires_at', '>', at)
      .andWhere((older) =>
        older
          .where('created_at', '<', keep.created_at)
          .orWhere((tie) =>
            tie
              .where('created_at', keep.created_at)
              .andWhere('id', '<', keep.id),
          ),
      )
      .update({ expires_at: at });
  }
}
