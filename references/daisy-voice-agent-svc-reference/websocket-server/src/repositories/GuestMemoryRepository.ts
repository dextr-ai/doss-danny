import { GuestMemory } from '../models/GuestMemory';
import { BaseRepository } from './BaseRepository';

function parseRow(row: any): GuestMemory {
  return {
    ...row,
    contacts:
      typeof row.contacts === 'string'
        ? JSON.parse(row.contacts)
        : (row.contacts ?? []),
    contact_count: Number(row.contact_count ?? 0),
  };
}

export class GuestMemoryRepository extends BaseRepository {
  private tableName = 'guest_memories';

  async findByHotelAndPhone(
    hotelId: string,
    phoneNumber: string,
  ): Promise<GuestMemory | null> {
    const row = await this.db(this.tableName)
      .where({ hotel_id: hotelId, phone_number: phoneNumber })
      .first();
    return row ? parseRow(row) : null;
  }

  /** Inserts the memory, or replaces the one already kept for that hotel and phone. */
  async upsert(memory: GuestMemory): Promise<void> {
    await this.db(this.tableName)
      .insert({ ...memory, contacts: JSON.stringify(memory.contacts) })
      .onConflict(['hotel_id', 'phone_number'])
      .merge([
        'first_name',
        'last_name',
        'contacts',
        'contact_count',
        'last_contact_at',
        'updated_at',
      ]);
  }

  async deleteByHotelAndPhone(
    hotelId: string,
    phoneNumber: string,
  ): Promise<number> {
    return this.db(this.tableName)
      .where({ hotel_id: hotelId, phone_number: phoneNumber })
      .delete();
  }

  /** The hotels that keep at least one memory. */
  async findHotelIds(): Promise<string[]> {
    const rows: { hotel_id: string }[] = await this.db(this.tableName).distinct(
      'hotel_id',
    );
    return rows.map((row) => row.hotel_id);
  }

  /** Deletes the hotel's memories whose guest has been silent since before `cutoff`. */
  async deleteSilentSince(hotelId: string, cutoff: Date): Promise<number> {
    return this.db(this.tableName)
      .where({ hotel_id: hotelId })
      .andWhere('last_contact_at', '<', cutoff)
      .delete();
  }

  /** The hotel's calls since `since` that have a summary, oldest first (for backfilling memories). */
  async findCallSummariesSince(
    hotelId: string,
    since: Date,
  ): Promise<
    {
      caller_phone_number: string;
      session_id: string;
      ended_at: Date;
      summary: string;
    }[]
  > {
    return this.db('conversations as c')
      .join('sessions as s', 's.id', 'c.conversation_session_id')
      .select(
        's.caller_phone_number',
        'c.conversation_session_id as session_id',
        'c.ended_at',
        'c.summary',
      )
      .where('c.hotel_id', hotelId)
      .andWhere('s.session_type', 'CALL')
      .whereNotNull('c.summary')
      .whereNotNull('c.ended_at')
      .andWhere('c.ended_at', '>=', since)
      .orderBy('c.ended_at', 'asc');
  }

  async deleteAllForHotel(hotelId: string): Promise<number> {
    return this.db(this.tableName).where({ hotel_id: hotelId }).delete();
  }
}
