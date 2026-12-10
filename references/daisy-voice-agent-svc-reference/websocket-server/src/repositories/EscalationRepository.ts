import { EscalationStatus } from '../dtos/enum/EscalationStatus';
import { Escalation } from '../models/Escalations';
import { BaseRepository } from './BaseRepository';

/** An escalation with the type of the session it was raised in (null when the session is gone). */
export type EscalationWithSessionType = Escalation & {
  session_type: string | null;
};

export class EscalationRepository extends BaseRepository {
  private tableName = 'escalations';

  async create(
    data: Omit<
      Escalation,
      'id' | 'created_at' | 'updated_at' | 'reminder_count'
    >,
  ): Promise<Escalation> {
    const [result] = await this.db(this.tableName)
      .insert({
        ...data,
        created_at: new Date(),
        updated_at: new Date(),
      })
      .returning('*');
    return result;
  }

  async findById(id: string): Promise<Escalation | null> {
    const result = await this.db(this.tableName).where({ id }).first();
    return result || null;
  }

  /** One of the hotel's escalations; null for another hotel's. */
  async findByIdForHotel(
    hotelId: string,
    id: string,
  ): Promise<EscalationWithSessionType | null> {
    const row = await this.withSessionType()
      .where('e.hotel_id', hotelId)
      .where('e.id', id)
      .first();
    return row || null;
  }

  /** The hotel's escalations created in [from, to), newest first, with the total count. */
  async findPageForHotel(
    hotelId: string,
    filter: {
      statuses?: EscalationStatus[];
      from: Date;
      to: Date;
      limit: number;
      offset: number;
    },
  ): Promise<{ rows: EscalationWithSessionType[]; total: number }> {
    const scope = (query: any) =>
      query
        .where('e.hotel_id', hotelId)
        .where('e.created_at', '>=', filter.from.toISOString())
        .where('e.created_at', '<', filter.to.toISOString())
        .modify((inner: any) => {
          if (filter.statuses) inner.whereIn('e.status', filter.statuses);
        });
    const rows = await scope(this.withSessionType())
      .orderBy('e.created_at', 'desc')
      .orderBy('e.id', 'desc')
      .limit(filter.limit)
      .offset(filter.offset);
    const counted = await scope(this.db(`${this.tableName} as e`))
      .count('e.id as count')
      .first();
    return { rows, total: Number(counted?.count || 0) };
  }

  private withSessionType() {
    return this.db(`${this.tableName} as e`)
      .leftJoin('sessions as s', 's.id', 'e.session_id')
      .select('e.*', 's.session_type');
  }

  async findByExternalMessageId(
    externalMessageId: string,
    hotelId: string,
  ): Promise<Escalation | null> {
    const result = await this.db(this.tableName)
      .where({ external_message_id: externalMessageId })
      .where({ hotel_id: hotelId })
      .first();
    return result || null;
  }

  async findByPhone(phone_number: string): Promise<Escalation | null> {
    const result = await this.db(this.tableName)
      .where({ phone_number })
      .first();
    return result || null;
  }

  async findEscalationBySessionId(
    session_id: string,
  ): Promise<Escalation[] | null> {
    const result = await this.db<Escalation>(this.tableName)
      .where({ session_id })
      .orderBy('created_at', 'desc');
    return result || null;
  }

  async getPaginatedEscalationsByHotelId(
    hotel_id: string,
    offset: number = 0,
    limit: number = 10,
    start_date?: Date,
    end_date?: Date,
  ): Promise<Escalation[]> {
    const result = this.db<Escalation>(this.tableName)
      .where('hotel_id', hotel_id)
      .modify((query) => {
        if (start_date && end_date) {
          query.andWhere('created_at', '>=', start_date.toISOString());
          query.andWhere('updated_at', '<=', end_date.toISOString());
        }
      })
      .orderBy('created_at', 'desc')
      .offset(offset)
      .limit(limit);
    return result;
  }

  async getTotalEscalationCountByHotelId(
    hotel_id: string,
    start_date?: Date,
    end_date?: Date,
  ): Promise<number> {
    const result = await this.db<Escalation>(this.tableName)
      .where('hotel_id', hotel_id)
      .modify((query) => {
        if (start_date && end_date) {
          query.andWhere('created_at', '>=', start_date.toISOString());
          query.andWhere('updated_at', '<=', end_date.toISOString());
        }
      })
      .count('id as count')
      .first();

    const total_count = Number(result?.count || 0);
    return total_count;
  }

  async findOpenSince(hotelId: string, since: Date): Promise<Escalation[]> {
    return this.db<Escalation>(this.tableName)
      .where('hotel_id', hotelId)
      .where('status', '!=', 'DONE')
      .where('created_at', '>=', since.toISOString())
      .orderBy('created_at', 'asc');
  }

  /**
   * The escalations left at the hotel since `since` from a phone number
   * whose digits are `phoneDigits` (stored numbers are compared as digits
   * only), newest first, at most `limit`. Those left on `excludeSessionId`
   * are left out.
   */
  async findRecentByPhone(
    hotelId: string,
    phoneDigits: string,
    since: Date,
    limit: number,
    excludeSessionId?: string,
  ): Promise<Escalation[]> {
    return this.db<Escalation>(this.tableName)
      .where('hotel_id', hotelId)
      .whereRaw("regexp_replace(phone_number, '[^0-9]', '', 'g') = ?", [
        phoneDigits,
      ])
      .where('created_at', '>=', since.toISOString())
      .modify((query) => {
        if (excludeSessionId) {
          query.where((inner) =>
            inner
              .whereNull('session_id')
              .orWhereNot('session_id', excludeSessionId),
          );
        }
      })
      .orderBy('created_at', 'desc')
      .limit(limit);
  }

  async findNeedingReminder(
    hotelId: string,
    delayMinutes: number,
    windowMinutes: number,
    maxReminders: number,
  ): Promise<Escalation[]> {
    const now = new Date();
    return this.db<Escalation>(this.tableName)
      .where('hotel_id', hotelId)
      .where('status', '!=', 'DONE')
      .whereNotNull('external_message_id')
      .whereRaw('COALESCE(reminder_count, 0) < ?', [maxReminders])
      .whereRaw(
        `(created_at + (? * (COALESCE(reminder_count, 0) + 1)) * interval '1 minute')
         BETWEEN (?::timestamp - ? * interval '1 minute') AND ?::timestamp`,
        [delayMinutes, now.toISOString(), windowMinutes, now.toISOString()],
      )
      .orderBy('created_at', 'asc');
  }

  async findAll(): Promise<Escalation[]> {
    return this.db(this.tableName);
  }

  async update(
    id: string,
    data: Partial<Omit<Escalation, 'id' | 'created_at' | 'updated_at'>>,
  ): Promise<Escalation | null> {
    const [result] = await this.db(this.tableName)
      .where({ id })
      .update({
        ...data,
        updated_at: new Date(),
      })
      .returning('*');

    return result || null;
  }

  /**
   * Moves the escalation to `to` in one statement, only if it is in one of
   * `from`. An IN_PROGRESS row not touched since `reclaimStaleBefore` also
   * qualifies, so a claim left by a crashed process does not block it forever.
   * @returns the updated escalation, or null when it was not in a qualifying state
   */
  async transitionStatus(
    id: string,
    from: EscalationStatus[],
    to: EscalationStatus,
    reclaimStaleBefore?: Date,
  ): Promise<Escalation | null> {
    const [result] = await this.db(this.tableName)
      .where({ id })
      .where((qualifying) => {
        qualifying.whereIn('status', from);
        if (reclaimStaleBefore) {
          qualifying.orWhere((stale) =>
            stale
              .where('status', EscalationStatus.IN_PROGRESS)
              .where('updated_at', '<', reclaimStaleBefore),
          );
        }
      })
      .update({ status: to, updated_at: new Date() })
      .returning('*');

    return result || null;
  }

  async delete(id: string): Promise<boolean> {
    const count = await this.db(this.tableName).where({ id }).delete();
    return count > 0;
  }
}
