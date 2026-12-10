import { Request } from 'express';
import { EscalationStatus } from '../dtos/enum/EscalationStatus';
import { SessionType } from '../dtos/enum/SessionType';
import { GuestLogListResponse } from '../guestLogs/contracts';
import {
  isUuid,
  parseDateRange,
  parsePage,
} from '../guestLogs/queryValidation';
import { Hotel } from '../models/Hotel';
import {
  EscalationRepository,
  EscalationWithSessionType,
} from '../repositories/EscalationRepository';
import { escalationAlertText } from '../services/escalation/escalationService';
import { hotelService } from '../services/hotel/hotelService';
import { notificationFactory } from '../services/notification/notificationFactory';
import logger from '../utils/logger';
import {
  ESCALATIONS_DEFAULT_RANGE_DAYS,
  EscalationApiStatus,
  EscalationSettableStatus,
  EscalationSource,
  GuestEscalation,
  GuestEscalationChange,
  GuestEscalationError,
} from './contracts';

type Query = Request['query'];

const LIST_STATUSES = [
  'open',
  'pending',
  'in_progress',
  'resolved',
  'resolved_silently',
  'all',
] as const;
type ListStatus = (typeof LIST_STATUSES)[number];

const SETTABLE_STATUSES: readonly string[] = [
  'in_progress',
  'resolved',
  'resolved_silently',
];

const API_STATUS: Record<EscalationStatus, EscalationApiStatus> = {
  [EscalationStatus.OPEN]: 'pending',
  [EscalationStatus.IN_PROGRESS]: 'in_progress',
  [EscalationStatus.DONE]: 'resolved',
};

const LIST_FILTER: Record<ListStatus, EscalationStatus[] | undefined> = {
  open: [EscalationStatus.OPEN, EscalationStatus.IN_PROGRESS],
  pending: [EscalationStatus.OPEN],
  in_progress: [EscalationStatus.IN_PROGRESS],
  resolved: [EscalationStatus.DONE],
  // Daisy has no silent resolve: nothing is stored under it.
  resolved_silently: [],
  all: undefined,
};

const ALERT_MARK: Record<EscalationStatus, string | null> = {
  [EscalationStatus.OPEN]: null,
  [EscalationStatus.IN_PROGRESS]: '🟡 In progress (set through the API)',
  [EscalationStatus.DONE]: '✅ Done (set through the API)',
};

/** Escalation alerts are posted with parse mode HTML; editing one keeps it. */
export interface AlertEditor {
  (
    hotelId: string,
    messageId: string,
    text: string,
  ): Promise<{ updated: boolean; error?: string }>;
}

export interface GuestEscalationServiceDeps {
  repository: Pick<
    EscalationRepository,
    'findByIdForHotel' | 'findPageForHotel' | 'transitionStatus'
  >;
  editAlert: AlertEditor;
  now: () => Date;
}

function sourceOf(sessionType: string | null): EscalationSource | null {
  switch (sessionType) {
    case SessionType.CALL:
      return 'call';
    case SessionType.SMS:
      return 'sms';
    case SessionType.CHAT:
    case SessionType.WEB:
      return 'web_chat';
    case SessionType.EMAIL:
      return 'email';
    default:
      return null;
  }
}

function toApi(row: EscalationWithSessionType): GuestEscalation {
  const status = API_STATUS[row.status];
  const updatedAt = new Date(row.updated_at).toISOString();
  return {
    id: row.id,
    source: sourceOf(row.session_type),
    status,
    reason: row.message,
    guest_name: row.full_name ?? null,
    guest_phone_number:
      row.session_type === SessionType.EMAIL
        ? null
        : (row.phone_number ?? null),
    conversation_id: row.session_id ?? null,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: updatedAt,
    resolved_at: row.status === EscalationStatus.DONE ? updatedAt : null,
  };
}

function invalid(message: string): GuestEscalationError {
  return new GuestEscalationError(400, 'invalid_request', message);
}

function parseListStatus(query: Query): ListStatus {
  const raw = query.status;
  if (raw === undefined || raw === '') return 'open';
  if (typeof raw !== 'string' || !LIST_STATUSES.some((s) => s === raw)) {
    throw invalid(`status must be one of ${LIST_STATUSES.join(', ')}`);
  }
  return raw as ListStatus;
}

/**
 * The hotel's escalations for an API key: the same rows as the chat alerts. Setting a status does
 * what the ✅ reaction does (DONE, which stops the reminders) and also edits the alert in the
 * hotel's chat, as the Alfred buttons do. Daisy never texts the guest on a status change.
 */
export class GuestEscalationService {
  constructor(private readonly deps: GuestEscalationServiceDeps) {}

  async list(
    hotelId: string,
    query: Query,
  ): Promise<GuestLogListResponse<GuestEscalation>> {
    const status = parseListStatus(query);
    const range = parseDateRange(
      query,
      this.deps.now(),
      ESCALATIONS_DEFAULT_RANGE_DAYS,
    );
    const page = parsePage(query);
    const statuses = LIST_FILTER[status];
    const { rows, total } =
      statuses && statuses.length === 0
        ? { rows: [], total: 0 }
        : await this.deps.repository.findPageForHotel(hotelId, {
            statuses,
            from: range.from,
            to: range.to,
            limit: page.limit,
            offset: page.offset,
          });
    return {
      data: rows.map(toApi),
      pagination: {
        page: page.page,
        limit: page.limit,
        total,
        has_more: page.offset + rows.length < total,
      },
    };
  }

  async get(hotelId: string, id: string): Promise<GuestEscalation> {
    return toApi(await this.find(hotelId, id));
  }

  async setStatus(input: {
    hotelId: string;
    id: string;
    body: unknown;
    dryRun: unknown;
  }): Promise<GuestEscalationChange> {
    const requested = parseSettable(input.body);
    const dryRun = parseDryRun(input.dryRun);
    const row = await this.find(input.hotelId, input.id);
    const target =
      requested === 'in_progress'
        ? EscalationStatus.IN_PROGRESS
        : EscalationStatus.DONE;
    const result = (
      changed: boolean,
      status: EscalationStatus,
      alert: { updated: boolean; error?: string } = { updated: false },
    ): GuestEscalationChange => ({
      dry_run: dryRun,
      id: row.id,
      previous_status: API_STATUS[row.status],
      status: API_STATUS[status],
      changed,
      chat_updated: alert.updated,
      ...(alert.error ? { chat_update_error: alert.error } : {}),
    });

    if (row.status === target) return result(false, row.status);
    if (row.status === EscalationStatus.DONE) {
      throw new GuestEscalationError(
        409,
        'already_resolved',
        'This escalation is already resolved',
      );
    }
    // A dry run answers as the real call would: `changed` and the status it would set.
    if (dryRun) return result(true, target);

    const from =
      target === EscalationStatus.IN_PROGRESS
        ? [EscalationStatus.OPEN]
        : [EscalationStatus.OPEN, EscalationStatus.IN_PROGRESS];
    const moved = await this.deps.repository.transitionStatus(
      row.id,
      from,
      target,
    );
    if (!moved) {
      // Someone (the ✅ reaction, the dashboard) changed it between the read and the write.
      const current = await this.find(input.hotelId, input.id);
      if (
        current.status === EscalationStatus.DONE &&
        target !== current.status
      ) {
        throw new GuestEscalationError(
          409,
          'already_resolved',
          'This escalation is already resolved',
        );
      }
      return result(false, current.status);
    }
    const alert = await this.markAlert(row, target);
    return result(true, target, alert);
  }

  private async find(
    hotelId: string,
    id: string,
  ): Promise<EscalationWithSessionType> {
    const row = isUuid(id)
      ? await this.deps.repository.findByIdForHotel(hotelId, id)
      : null;
    if (!row) {
      throw new GuestEscalationError(404, 'not_found', 'Escalation not found');
    }
    return row;
  }

  /** The alert text with its mark; the status is saved whatever happens here. */
  private async markAlert(
    row: EscalationWithSessionType,
    status: EscalationStatus,
  ): Promise<{ updated: boolean; error?: string }> {
    const mark = ALERT_MARK[status];
    if (!row.external_message_id || !mark) return { updated: false };
    const text = `${mark}\n\n${escalationAlertText(row, row.session_type ?? undefined)}`;
    return this.deps.editAlert(row.hotel_id, row.external_message_id, text);
  }
}

function parseSettable(body: unknown): EscalationSettableStatus {
  const status = (body as { status?: unknown } | null)?.status;
  if (typeof status !== 'string' || !SETTABLE_STATUSES.includes(status)) {
    throw invalid(`"status" must be one of: ${SETTABLE_STATUSES.join(', ')}`);
  }
  const notify = (body as { notify_guest?: unknown }).notify_guest;
  if (notify !== undefined && typeof notify !== 'boolean') {
    throw invalid('"notify_guest" must be true or false');
  }
  // Same rule as Alfred's: required for in_progress and resolved; resolved_silently never texts.
  if (notify === undefined && status !== 'resolved_silently') {
    throw invalid(
      '"notify_guest" (true or false) is required for in_progress and resolved',
    );
  }
  if (notify === true) {
    throw invalid(
      'Daisy escalations never text the guest on a status change: send "notify_guest": false',
    );
  }
  return status as EscalationSettableStatus;
}

function parseDryRun(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw invalid('dry_run must be true or false');
}

/** Edits the hotel's chat alert (Slack, Teams or Telegram) through its notification service. */
export async function editHotelAlert(
  hotelId: string,
  messageId: string,
  text: string,
): Promise<{ updated: boolean; error?: string }> {
  try {
    const hotel: Hotel = await hotelService.getHotelById(hotelId);
    const chatId = hotel.telegram_check_in_group_id;
    const chat = notificationFactory.getChatService(hotel.notification_type);
    if (!chatId || !chat.editMessage) {
      return {
        updated: false,
        error: 'This hotel has no chat that can update alerts',
      };
    }
    await chat.editMessage(chatId, messageId, {
      message: text,
      parseMode: 'HTML',
    });
    return { updated: true };
  } catch (error) {
    logger.warn(
      `guestEscalations: alert for hotel ${hotelId} not updated: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return {
      updated: false,
      error: 'The alert in the hotel chat was not updated',
    };
  }
}

export const guestEscalationService = new GuestEscalationService({
  repository: new EscalationRepository(),
  editAlert: editHotelAlert,
  now: () => new Date(),
});
