/* global setTimeout, clearTimeout */
import { randomUUID } from 'crypto';
import { SessionType } from '../../dtos/enum/SessionType';
import { GuestMemory, GuestMemoryChannel } from '../../models/GuestMemory';
import { Hotel } from '../../models/Hotel';
import { CustomerRepository } from '../../repositories/CustomerRepository';
import { GuestMemoryRepository } from '../../repositories/GuestMemoryRepository';
import { GuestMemoryConfig } from '../../types/hotelConfiguration';
import { convertToPhoneNumber, formatPhoneNumber } from '../../utils/helper';
import { KpiStat, logKpi } from '../../utils/kpiLogger';
import logger from '../../utils/logger';
import { hotelService } from '../hotel/hotelService';
import { hotelConfigurationService } from '../hotelConfiguration/hotelConfigurationService';
import {
  addContact,
  buildAssistantRequestResponse,
  cleanName,
  EMPTY_GUEST_MEMORY_VARIABLES,
  GuestMemoryVariables,
  guestMemoryVariables,
  isMemoryCurrent,
  memoryPhone,
  redactGuestText,
  renderGuestMemory,
  ResolvedGuestMemoryConfig,
  resolveGuestMemoryConfig,
  VapiAssistantRequestResponse,
  visibleContacts,
} from './guestMemory';

/**
 * Everything Daisy does to answer VAPI's assistant-request (hotel settings and memory) fits in
 * this, well inside VAPI's 3 s wait, so the greeting is never held back longer.
 */
export const ASSISTANT_REQUEST_DEADLINE_MS = 1500;
/** The memory read at call start must not hold the greeting back longer than this. */
export const CALL_START_LOOKUP_TIMEOUT_MS = 800;
/** Refreshing a hotel's settings at call start gives up after this; the last ones known are used. */
export const HOTEL_LOOKUP_TIMEOUT_MS = 1500;
/** A hotel's settings are reused this long, so a toggle takes effect within a minute. */
const HOTEL_CACHE_TTL_MS = 60 * 1000;
/** Numbers remembered in the hotel cache; the oldest go first. */
const HOTEL_CACHE_MAX_ENTRIES = 500;
const MAX_GUEST_TEXT_CHARS = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

const CHANNEL_BY_SESSION_TYPE: Partial<
  Record<SessionType, GuestMemoryChannel>
> = {
  [SessionType.CALL]: 'CALL',
  [SessionType.SMS]: 'SMS',
  [SessionType.CHAT]: 'CHAT',
  [SessionType.WEB]: 'CHAT',
  [SessionType.EMAIL]: 'EMAIL',
};

export interface RecordConversationInput {
  hotelId: string;
  guestPhone: string | null | undefined;
  channel: GuestMemoryChannel;
  /** When the conversation ended. */
  at: Date;
  summary: string | null | undefined;
  sessionId?: string;
  /** The name the guest gave in this conversation, when known. */
  firstName?: string | null;
  lastName?: string | null;
}

export interface GuestMemoryDeps {
  repository: Pick<
    GuestMemoryRepository,
    | 'findByHotelAndPhone'
    | 'upsert'
    | 'deleteByHotelAndPhone'
    | 'deleteSilentSince'
    | 'findCallSummariesSince'
    | 'findHotelIds'
  >;
  loadConfig: (hotelId: string) => Promise<GuestMemoryConfig | null>;
  findHotelByAssistantPhone: (phone: string) => Promise<Hotel | null>;
  findHotelById: (hotelId: string) => Promise<Hotel | null>;
  /** The name on the hotel's latest customer record with this phone, if any. */
  findCustomerName: (
    hotelId: string,
    phone: string,
  ) => Promise<{ first_name: string | null; last_name: string | null } | null>;
  now: () => Date;
}

interface HotelEntry {
  hotel: Hotel | null;
  config: ResolvedGuestMemoryConfig;
  expiresAt: number;
}

/**
 * A guest's phone as memories are keyed, with the hotel's country code added when it came
 * without one. Null for anything that isn't a phone number (web-chat and email ids), checked
 * before formatting so letters are never stripped into a number.
 */
function guestPhoneForHotel(
  raw: string | null | undefined,
  hotel: Pick<Hotel, 'country'> | null,
): string | null {
  if (!raw || !/^[+\d\s().-]+$/.test(raw.trim())) return null;
  if (!hotel) return memoryPhone(raw);
  try {
    return memoryPhone(formatPhoneNumber(raw, hotel.country));
  } catch {
    return memoryPhone(raw);
  }
}

/** The hotel's own numbers, which are never remembered as guests. */
function hotelNumbers(hotel: Hotel | null): Set<string> {
  return new Set(
    [
      hotel?.assistant_phone_number,
      hotel?.sms_number,
      hotel?.internal_phone_number,
    ]
      .map((n) => memoryPhone(n))
      .filter((n): n is string => Boolean(n)),
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Keeps and reads what the agents remember about returning guests (see `guestMemory.ts`). */
export class GuestMemoryService {
  private hotelCache = new Map<string, HotelEntry>();

  constructor(private deps: GuestMemoryDeps) {}

  /** Adds one finished conversation to the guest's memory, when the hotel has memory on. */
  async recordConversation(input: RecordConversationInput): Promise<void> {
    if (!input.summary?.trim()) return;
    const config = resolveGuestMemoryConfig(
      await this.deps.loadConfig(input.hotelId),
    );
    if (!config.enabled) return;
    const hotel = await this.deps
      .findHotelById(input.hotelId)
      .catch(() => null);
    const phone = guestPhoneForHotel(input.guestPhone, hotel);
    if (!phone || hotelNumbers(hotel).has(phone)) return;

    const now = this.deps.now();
    const previous = await this.deps.repository.findByHotelAndPhone(
      input.hotelId,
      phone,
    );
    const current =
      previous && isMemoryCurrent(previous, now, config.retentionDays)
        ? previous
        : null;
    const merged = addContact(
      current,
      {
        at: input.at.toISOString(),
        channel: input.channel,
        summary: input.summary,
        session_id: input.sessionId,
      },
      now,
      config.retentionDays,
    );

    let firstName = cleanName(input.firstName);
    let lastName = firstName ? cleanName(input.lastName) : null;
    if (!firstName && current?.first_name) {
      firstName = current.first_name;
      lastName = current.last_name;
    }
    if (!firstName) {
      const customer = await this.deps
        .findCustomerName(input.hotelId, phone)
        .catch(() => null);
      firstName = cleanName(customer?.first_name);
      lastName = firstName ? cleanName(customer?.last_name) : null;
    }

    await this.deps.repository.upsert({
      id: previous?.id ?? randomUUID(),
      hotel_id: input.hotelId,
      phone_number: phone,
      first_name: firstName,
      last_name: lastName,
      ...merged,
      created_at: current?.created_at ?? now,
      updated_at: now,
    });
    await this.deps.repository.deleteSilentSince(
      input.hotelId,
      new Date(now.getTime() - config.retentionDays * DAY_MS),
    );
    logKpi({
      stat: KpiStat.GuestMemorySaved,
      value: 1,
      contextName: 'GuestMemoryService.recordConversation',
      clientId: input.hotelId,
    });
  }

  /** Adds the messages a guest just sent by text, chat or email to their memory. */
  async recordGuestTexts(input: {
    hotelId: string;
    sessionId: string;
    sessionType: SessionType;
    guestPhone: string;
    at: Date;
    messages: string[];
  }): Promise<void> {
    const channel = CHANNEL_BY_SESSION_TYPE[input.sessionType];
    if (!channel || channel === 'CALL') return;
    const said = redactGuestText(
      input.messages
        .map((m) => m.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' / '),
    ).slice(-MAX_GUEST_TEXT_CHARS);
    if (!said) return;
    await this.recordConversation({
      hotelId: input.hotelId,
      guestPhone: input.guestPhone,
      channel,
      at: input.at,
      summary: `Guest wrote: "${said}"`,
      sessionId: input.sessionId,
    });
  }

  /**
   * The memory for one guest of the hotel answering on `assistantPhone`, for the text agent;
   * empty values when there is none. The guest's current text conversation on `channel` is
   * left out, since the agent already has it.
   */
  async memoryTextForGuest(
    assistantPhone: string,
    guestPhone: string,
    channel: GuestMemoryChannel = 'SMS',
  ): Promise<GuestMemoryVariables> {
    const entry = await this.hotelForAssistantPhone(assistantPhone);
    if (!entry.hotel || !entry.config.enabled) {
      return EMPTY_GUEST_MEMORY_VARIABLES;
    }
    const phone = guestPhoneForHotel(guestPhone, entry.hotel);
    if (!phone || hotelNumbers(entry.hotel).has(phone)) {
      return EMPTY_GUEST_MEMORY_VARIABLES;
    }
    const memory = await this.deps.repository.findByHotelAndPhone(
      entry.hotel.id,
      phone,
    );
    return guestMemoryVariables(
      memory,
      entry.config,
      this.deps.now(),
      entry.hotel.timezone,
      channel,
    );
  }

  /**
   * Answers VAPI's `assistant-request` for a hotel whose phone number asks Daisy which
   * assistant takes the call. Returns the hotel's assistant with the caller's memory as template
   * values. Throws only when the number has no assistant set (or its settings can't be read and
   * were never read before), so VAPI sends the call to the number's `fallbackDestination`; a
   * slow or failed memory read starts the call without it.
   */
  async answerAssistantRequest(message: {
    phoneNumber?: { number?: string } | null;
    customer?: { number?: string } | null;
  }): Promise<VapiAssistantRequestResponse> {
    const deadline = Date.now() + ASSISTANT_REQUEST_DEADLINE_MS;
    const assistantPhone = convertToPhoneNumber(message.phoneNumber?.number);
    const entry = assistantPhone
      ? await this.hotelForAssistantPhone(
          assistantPhone,
          Math.min(HOTEL_LOOKUP_TIMEOUT_MS, deadline - Date.now()),
        )
      : null;
    if (!entry?.hotel || !entry.config.voiceAssistantId) {
      throw new Error(
        `Guest memory: no voice assistant set for number ending ${assistantPhone?.slice(-4) ?? '?'}`,
      );
    }
    const { hotel, config } = entry;
    const assistantId = config.voiceAssistantId as string;
    const phone = memoryPhone(message.customer?.number);
    const kpi = (stat: (typeof KpiStat)[keyof typeof KpiStat]) =>
      logKpi({
        stat,
        value: 1,
        contextName: 'GuestMemoryService.answerAssistantRequest',
        clientId: hotel.assistant_phone_number ?? hotel.id,
      });
    if (!config.enabled || !phone || hotelNumbers(hotel).has(phone)) {
      kpi(KpiStat.GuestMemoryCallNew);
      return buildAssistantRequestResponse(
        assistantId,
        EMPTY_GUEST_MEMORY_VARIABLES,
      );
    }

    try {
      const timeLeft = Math.min(
        CALL_START_LOOKUP_TIMEOUT_MS,
        deadline - Date.now(),
      );
      if (timeLeft <= 0) throw new Error('no time left before the call starts');
      const memory = await withTimeout(
        this.deps.repository.findByHotelAndPhone(hotel.id, phone),
        timeLeft,
      );
      const variables = guestMemoryVariables(
        memory,
        config,
        this.deps.now(),
        hotel.timezone,
      );
      kpi(
        variables.guest_memory
          ? KpiStat.GuestMemoryCallRemembered
          : KpiStat.GuestMemoryCallNew,
      );
      return buildAssistantRequestResponse(assistantId, variables);
    } catch (err) {
      logger.warn('Guest memory lookup at call start failed', {
        hotelId: hotel.id,
        error: err instanceof Error ? err.message : String(err),
      });
      kpi(KpiStat.GuestMemoryCallLookupFailed);
      return buildAssistantRequestResponse(
        assistantId,
        EMPTY_GUEST_MEMORY_VARIABLES,
      );
    }
  }

  /**
   * Builds memories from the hotel's calls of the last `days` days, so a hotel that turns memory
   * on remembers its past callers from day one. Running it again changes nothing. Returns how
   * many guests were saved.
   */
  async backfillHotel(hotelId: string, days: number): Promise<number> {
    const config = resolveGuestMemoryConfig(
      await this.deps.loadConfig(hotelId),
    );
    if (!config.enabled) return 0;
    const hotel = await this.deps.findHotelById(hotelId).catch(() => null);
    const own = hotelNumbers(hotel);
    const now = this.deps.now();
    const lookBack = Math.min(days, config.retentionDays);
    const calls = await this.deps.repository.findCallSummariesSince(
      hotelId,
      new Date(now.getTime() - lookBack * DAY_MS),
    );
    const byPhone = new Map<string, typeof calls>();
    for (const call of calls) {
      const phone = memoryPhone(call.caller_phone_number);
      if (!phone || own.has(phone)) continue;
      byPhone.set(phone, [...(byPhone.get(phone) ?? []), call]);
    }

    let saved = 0;
    for (const [phone, guestCalls] of byPhone) {
      const previous = await this.deps.repository.findByHotelAndPhone(
        hotelId,
        phone,
      );
      const current =
        previous && isMemoryCurrent(previous, now, config.retentionDays)
          ? previous
          : null;
      let state: Pick<
        GuestMemory,
        'contacts' | 'contact_count' | 'last_contact_at'
      > | null = null;
      for (const call of guestCalls) {
        state = addContact(
          state,
          {
            at: new Date(call.ended_at).toISOString(),
            channel: 'CALL',
            summary: call.summary,
            session_id: call.session_id,
          },
          now,
          config.retentionDays,
        );
      }
      // Keep what was remembered live (texts, newer calls) on top of the replayed calls.
      for (const contact of [...(current?.contacts ?? [])].reverse()) {
        if (
          state?.contacts.some(
            (c) =>
              c.session_id === contact.session_id &&
              c.channel === contact.channel,
          )
        )
          continue;
        state = addContact(state, contact, now, config.retentionDays);
      }
      if (!state || state.contacts.length === 0) continue;
      let firstName = current?.first_name ?? null;
      let lastName = current?.last_name ?? null;
      if (!firstName) {
        const customer = await this.deps
          .findCustomerName(hotelId, phone)
          .catch(() => null);
        firstName = cleanName(customer?.first_name);
        lastName = firstName ? cleanName(customer?.last_name) : null;
      }
      await this.deps.repository.upsert({
        id: previous?.id ?? randomUUID(),
        hotel_id: hotelId,
        phone_number: phone,
        first_name: firstName,
        last_name: lastName,
        contacts: state.contacts,
        contact_count: Math.max(
          state.contact_count,
          current?.contact_count ?? 0,
        ),
        last_contact_at: state.last_contact_at,
        created_at: current?.created_at ?? now,
        updated_at: now,
      });
      saved += 1;
    }
    logger.info('Guest memory backfill finished', {
      hotelId,
      calls: calls.length,
      guests: saved,
    });
    return saved;
  }

  /**
   * Deletes, at every hotel, the memories of guests silent for longer than the hotel's retention
   * period, including hotels where nobody new is being remembered. Run daily. A hotel that fails
   * doesn't stop the others; it is listed in `failedHotelIds`.
   */
  async deleteExpiredMemories(): Promise<{
    deleted: number;
    failedHotelIds: string[];
  }> {
    const now = this.deps.now();
    let deleted = 0;
    const failedHotelIds: string[] = [];
    for (const hotelId of await this.deps.repository.findHotelIds()) {
      const kpi = {
        contextName: 'GuestMemoryService.deleteExpiredMemories',
        clientId: hotelId,
      };
      try {
        const config = resolveGuestMemoryConfig(
          await this.deps.loadConfig(hotelId),
        );
        const count = await this.deps.repository.deleteSilentSince(
          hotelId,
          new Date(now.getTime() - config.retentionDays * DAY_MS),
        );
        deleted += count;
        logKpi({
          stat: KpiStat.GuestMemoryRetentionSwept,
          value: count,
          ...kpi,
        });
      } catch (err) {
        failedHotelIds.push(hotelId);
        logKpi({ stat: KpiStat.GuestMemoryRetentionFailed, value: 1, ...kpi });
        logger.error('Guest memory retention sweep failed for a hotel', {
          hotelId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    logger.info('Guest memory retention sweep finished', {
      deleted,
      failedHotels: failedHotelIds.length,
    });
    return { deleted, failedHotelIds };
  }

  /** Deletes what the hotel remembers about one guest. Returns whether there was a memory. */
  async forgetGuest(hotelId: string, guestPhone: string): Promise<boolean> {
    const hotel = await this.deps.findHotelById(hotelId).catch(() => null);
    const phone = guestPhoneForHotel(guestPhone, hotel);
    if (!phone) return false;
    return (
      (await this.deps.repository.deleteByHotelAndPhone(hotelId, phone)) > 0
    );
  }

  /** The memory as stored, for staff views; null when there is none or it has expired. */
  async getMemory(
    hotelId: string,
    guestPhone: string,
  ): Promise<{ memory: GuestMemory; text: string } | null> {
    const hotel = await this.deps.findHotelById(hotelId).catch(() => null);
    const phone = guestPhoneForHotel(guestPhone, hotel);
    if (!phone) return null;
    const [memory, rawConfig] = await Promise.all([
      this.deps.repository.findByHotelAndPhone(hotelId, phone),
      this.deps.loadConfig(hotelId),
    ]);
    const config = resolveGuestMemoryConfig(rawConfig);
    const now = this.deps.now();
    if (!memory || !isMemoryCurrent(memory, now, config.retentionDays)) {
      return null;
    }
    const visible = {
      ...memory,
      ...visibleContacts(memory, now, config.retentionDays),
    };
    return {
      memory: visible,
      text: renderGuestMemory(visible, now, hotel?.timezone),
    };
  }

  /**
   * The hotel answering on this number and its memory settings, cached for a minute. A refresh
   * that fails or is slow keeps serving the last known settings; with none known, it throws.
   */
  private async hotelForAssistantPhone(
    assistantPhone: string,
    timeoutMs: number = HOTEL_LOOKUP_TIMEOUT_MS,
  ): Promise<HotelEntry> {
    const key = convertToPhoneNumber(assistantPhone) ?? '';
    const cached = this.hotelCache.get(key);
    const nowMs = Date.now();
    if (cached && cached.expiresAt > nowMs) return cached;
    try {
      const entry = await withTimeout(
        (async () => {
          const hotel = await this.deps.findHotelByAssistantPhone(key);
          const config = resolveGuestMemoryConfig(
            hotel ? await this.deps.loadConfig(hotel.id) : null,
          );
          return { hotel, config, expiresAt: Date.now() + HOTEL_CACHE_TTL_MS };
        })(),
        timeoutMs,
      );
      this.hotelCache.delete(key);
      this.hotelCache.set(key, entry);
      while (this.hotelCache.size > HOTEL_CACHE_MAX_ENTRIES) {
        const oldest = this.hotelCache.keys().next().value;
        if (oldest === undefined) break;
        this.hotelCache.delete(oldest);
      }
      return entry;
    } catch (err) {
      if (cached) {
        logger.warn(
          'Guest memory: hotel settings refresh failed, using the last known',
          {
            error: err instanceof Error ? err.message : String(err),
          },
        );
        return cached;
      }
      throw err;
    }
  }
}

const customerRepository = new CustomerRepository();

export const guestMemoryService = new GuestMemoryService({
  repository: new GuestMemoryRepository(),
  loadConfig: async (hotelId) =>
    (await hotelConfigurationService.getHotelConfigurationByHotelId(hotelId))
      ?.guest_memory_configuration ?? null,
  findHotelByAssistantPhone: (phone) =>
    hotelService.getHotelByAssistantPhoneNumber(phone),
  findHotelById: (hotelId) => hotelService.getHotelById(hotelId),
  findCustomerName: (hotelId, phone) =>
    customerRepository.findLatestNameByHotelAndPhone(hotelId, phone),
  now: () => new Date(),
});
