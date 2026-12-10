import {
  UrgentAlert,
  UrgentAlertAttempt,
  UrgentAlertStatus,
} from '../models/UrgentAlert';
import { BaseRepository } from './BaseRepository';

const UNIQUE_VIOLATION = '23505';

function parseRow(row: any): UrgentAlert {
  return {
    ...row,
    attempts:
      typeof row.attempts === 'string'
        ? JSON.parse(row.attempts)
        : (row.attempts ?? []),
    round: Number(row.round),
    step: Number(row.step),
  };
}

export class UrgentAlertRepository extends BaseRepository {
  private tableName = 'urgent_alerts';

  /** Saves a new alert; null when the conversation already has an active one. */
  async create(alert: UrgentAlert): Promise<UrgentAlert | null> {
    try {
      const [row] = await this.db(this.tableName)
        .insert({ ...alert, attempts: JSON.stringify(alert.attempts) })
        .returning('*');
      return parseRow(row);
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) return null;
      throw error;
    }
  }

  async setEscalation(id: string, escalationId: string): Promise<void> {
    await this.db(this.tableName)
      .where({ id })
      .update({ escalation_id: escalationId, updated_at: new Date() });
  }

  async findById(id: string): Promise<UrgentAlert | null> {
    const row = await this.db(this.tableName).where({ id }).first();
    return row ? parseRow(row) : null;
  }

  /** The hotel's active alert for this session, if one is already running. */
  async findActiveForSession(
    hotelId: string,
    sessionId: string,
  ): Promise<UrgentAlert | null> {
    const row = await this.db(this.tableName)
      .where({
        hotel_id: hotelId,
        session_id: sessionId,
        status: UrgentAlertStatus.ACTIVE,
      })
      .first();
    return row ? parseRow(row) : null;
  }

  /**
   * Takes the alert for the Daisy task `owner` until `leaseUntil`, when it is
   * active, due and nobody else holds it. Null when it isn't.
   */
  async claim(
    id: string,
    owner: string,
    now: Date,
    leaseUntil: Date,
  ): Promise<UrgentAlert | null> {
    const [row] = await this.db(this.tableName)
      .where({ id, status: UrgentAlertStatus.ACTIVE })
      .where('next_run_at', '<=', now)
      .where((free) =>
        free.whereNull('lease_until').orWhere('lease_until', '<', now),
      )
      .update({ lease_until: leaseUntil, lease_owner: owner, updated_at: now })
      .returning('*');
    return row ? parseRow(row) : null;
  }

  /** Active alerts that are due and held by no running task, oldest first. */
  async findDueIds(now: Date): Promise<string[]> {
    const rows: { id: string }[] = await this.db(this.tableName)
      .select('id')
      .where({ status: UrgentAlertStatus.ACTIVE })
      .where('next_run_at', '<=', now)
      .where((free) =>
        free.whereNull('lease_until').orWhere('lease_until', '<', now),
      )
      .orderBy('next_run_at', 'asc');
    return rows.map((row) => row.id);
  }

  /**
   * Saves the progress of an active alert that `owner` still holds; false when
   * it ended or another task took it over.
   */
  async saveProgress(
    id: string,
    owner: string,
    data: {
      round: number;
      step: number;
      next_run_at: Date;
      lease_until: Date | null;
      attempts: UrgentAlertAttempt[];
    },
  ): Promise<boolean> {
    const updated = await this.db(this.tableName)
      .where({ id, status: UrgentAlertStatus.ACTIVE, lease_owner: owner })
      .update({
        ...data,
        attempts: JSON.stringify(data.attempts),
        updated_at: new Date(),
      });
    return updated > 0;
  }

  /** Ends an active alert; false when it had already ended. */
  async finish(
    id: string,
    status: UrgentAlertStatus.ACKNOWLEDGED | UrgentAlertStatus.STOPPED,
    data: { acknowledged_by?: string | null; attempts?: UrgentAlertAttempt[] },
    now: Date,
  ): Promise<UrgentAlert | null> {
    const [row] = await this.db(this.tableName)
      .where({ id, status: UrgentAlertStatus.ACTIVE })
      .update({
        status,
        lease_until: null,
        lease_owner: null,
        updated_at: now,
        ...(status === UrgentAlertStatus.ACKNOWLEDGED
          ? {
              acknowledged_at: now,
              acknowledged_by: data.acknowledged_by ?? null,
            }
          : {}),
        ...(data.attempts ? { attempts: JSON.stringify(data.attempts) } : {}),
      })
      .returning('*');
    return row ? parseRow(row) : null;
  }
}
