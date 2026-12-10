/* global beforeEach, describe, expect, it, setTimeout */
import { randomUUID } from 'crypto';
import { SessionType } from '../../../dtos/enum/SessionType';
import { Hotel } from '../../../models/Hotel';
import { GuestMemoryRepository } from '../../../repositories/GuestMemoryRepository';
import { installPgMemTestContextWithoutHotel } from '../../../test/db/createPgMemTestContext';
import { Country } from '../../../types/enums';
import { GuestMemoryConfig } from '../../../types/hotelConfiguration';
import {
  ASSISTANT_REQUEST_DEADLINE_MS,
  CALL_START_LOOKUP_TIMEOUT_MS,
  GuestMemoryDeps,
  GuestMemoryService,
} from '../guestMemoryService';

const HOTEL_ID = '11111111-1111-1111-1111-111111111111';
const ASSISTANT_PHONE = '18285550100';
const GUEST = '+15555550142';
const NOW = new Date('2026-12-03T18:00:00Z');

const HOTEL = {
  id: HOTEL_ID,
  name: 'The Haven Hotel',
  assistant_phone_number: ASSISTANT_PHONE,
  timezone: 'America/New_York',
  country: Country.US,
} as unknown as Hotel;

describe('GuestMemoryService', () => {
  const ctx = installPgMemTestContextWithoutHotel();
  let config: GuestMemoryConfig | null;
  let customerName: {
    first_name: string | null;
    last_name: string | null;
  } | null;
  let repository: GuestMemoryRepository;

  function service(overrides: Partial<GuestMemoryDeps> = {}) {
    return new GuestMemoryService({
      repository,
      loadConfig: async () => config,
      findHotelByAssistantPhone: async (phone) =>
        phone === ASSISTANT_PHONE ? HOTEL : null,
      findHotelById: async (id) => (id === HOTEL_ID ? HOTEL : null),
      findCustomerName: async () => customerName,
      now: () => NOW,
      ...overrides,
    });
  }

  const call = (overrides: Record<string, unknown> = {}) => ({
    hotelId: HOTEL_ID,
    guestPhone: GUEST,
    channel: 'CALL' as const,
    at: new Date('2026-12-03T17:00:00Z'),
    summary:
      'Laurie asked about the pet fee and the Juliet King for Dec 20-22.',
    sessionId: 'session-1',
    ...overrides,
  });

  beforeEach(() => {
    repository = new GuestMemoryRepository(ctx.knex);
    config = { enabled: true, voice_assistant_id: 'assistant-haven' };
    customerName = null;
  });

  describe('recordConversation', () => {
    it('saves nothing when the hotel has memory off', async () => {
      config = { enabled: false };
      await service().recordConversation(call());
      expect(
        await repository.findByHotelAndPhone(HOTEL_ID, '15555550142'),
      ).toBeNull();
    });

    it('saves nothing for a withheld or web-chat caller id', async () => {
      await service().recordConversation(call({ guestPhone: 'Anonymous' }));
      await service().recordConversation(call({ guestPhone: randomUUID() }));
      expect(await ctx.knex('guest_memories').count('* as n')).toEqual([
        { n: 0 },
      ]);
    });

    it('remembers the call and the name the guest gave', async () => {
      await service().recordConversation(
        call({ firstName: 'laurie', lastName: 'logan' }),
      );
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved).toMatchObject({
        first_name: 'Laurie',
        last_name: 'Logan',
        contact_count: 1,
      });
      expect(saved?.contacts[0]).toMatchObject({
        channel: 'CALL',
        session_id: 'session-1',
      });
    });

    it('keeps an earlier name, and falls back to the customer record', async () => {
      customerName = { first_name: 'Laurie', last_name: 'Logan' };
      await service().recordConversation(call());
      customerName = { first_name: 'Someone', last_name: 'Else' };
      await service().recordConversation(
        call({ sessionId: 'session-2', at: new Date('2026-12-03T17:30:00Z') }),
      );
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved?.first_name).toBe('Laurie');
      expect(saved?.contact_count).toBe(2);
      expect(saved?.contacts.map((c) => c.session_id)).toEqual([
        'session-2',
        'session-1',
      ]);
    });

    it('takes a new name the caller gives over the remembered one', async () => {
      await service().recordConversation(call({ firstName: 'Laurie' }));
      await service().recordConversation(
        call({ sessionId: 'session-2', firstName: 'Mark', lastName: null }),
      );
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved?.first_name).toBe('Mark');
      expect(saved?.last_name).toBeNull();
    });

    it('deletes memories of guests silent past the retention period', async () => {
      await repository.upsert({
        id: randomUUID(),
        hotel_id: HOTEL_ID,
        phone_number: '15555550999',
        first_name: 'Old',
        last_name: null,
        contacts: [],
        contact_count: 1,
        last_contact_at: new Date('2025-06-01T00:00:00Z'),
        created_at: new Date('2025-06-01T00:00:00Z'),
        updated_at: new Date('2025-06-01T00:00:00Z'),
      });
      await service().recordConversation(call());
      expect(
        await repository.findByHotelAndPhone(HOTEL_ID, '15555550999'),
      ).toBeNull();
    });
  });

  describe('recordGuestTexts', () => {
    it('remembers what the guest texted, quoted', async () => {
      await service().recordGuestTexts({
        hotelId: HOTEL_ID,
        sessionId: 'sms-1',
        sessionType: SessionType.SMS,
        guestPhone: '15555550142',
        at: new Date('2026-12-03T16:00:00Z'),
        messages: ['Do you allow dogs?', '  We want Dec 20 '],
      });
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved?.contacts[0]).toMatchObject({
        channel: 'SMS',
        summary: 'Guest wrote: "Do you allow dogs? / We want Dec 20"',
      });
    });

    it('ignores call sessions', async () => {
      await service().recordGuestTexts({
        hotelId: HOTEL_ID,
        sessionId: 'c',
        sessionType: SessionType.CALL,
        guestPhone: '15555550142',
        at: NOW,
        messages: ['hi'],
      });
      expect(
        await repository.findByHotelAndPhone(HOTEL_ID, '15555550142'),
      ).toBeNull();
    });
  });

  describe('answerAssistantRequest', () => {
    const request = (caller = GUEST, number = `+${ASSISTANT_PHONE}`) => ({
      phoneNumber: { number },
      customer: { number: caller },
    });

    it('greets a remembered caller by name and hands the agent the memory', async () => {
      await service().recordConversation(call({ firstName: 'Laurie' }));
      const response = await service().answerAssistantRequest(request());
      expect(response.assistantId).toBe('assistant-haven');
      expect(response.assistantOverrides.variableValues.guest_first_name).toBe(
        'Laurie',
      );
      expect(response.assistantOverrides.variableValues.guest_memory).toContain(
        'pet fee',
      );
    });

    it('starts a new caller with empty values', async () => {
      const response = await service().answerAssistantRequest(
        request('+15555550000'),
      );
      expect(response).toEqual({
        assistantId: 'assistant-haven',
        assistantOverrides: {
          variableValues: { guest_memory: '', guest_first_name: '' },
        },
      });
    });

    it('still answers with the assistant when memory is turned off', async () => {
      await service().recordConversation(call({ firstName: 'Laurie' }));
      config = { enabled: false, voice_assistant_id: 'assistant-haven' };
      const response = await service().answerAssistantRequest(request());
      expect(response.assistantId).toBe('assistant-haven');
      expect(response.assistantOverrides.variableValues.guest_memory).toBe('');
    });

    it('throws for a number with no assistant set, so VAPI uses the fallback', async () => {
      await expect(
        service().answerAssistantRequest(request(GUEST, '+18005550000')),
      ).rejects.toThrow('no voice assistant');
      config = { enabled: true };
      await expect(service().answerAssistantRequest(request())).rejects.toThrow(
        'no voice assistant',
      );
    });

    it('starts the call without memory when the lookup is too slow', async () => {
      const slow = service({
        repository: {
          ...repository,
          findByHotelAndPhone: () => new Promise(() => {}),
        } as unknown as GuestMemoryRepository,
      });
      const started = Date.now();
      const response = await slow.answerAssistantRequest(request());
      expect(Date.now() - started).toBeLessThan(
        CALL_START_LOOKUP_TIMEOUT_MS + 500,
      );
      expect(response.assistantId).toBe('assistant-haven');
      expect(response.assistantOverrides.variableValues.guest_memory).toBe('');
    });

    it('keeps the whole answer within one deadline when the hotel settings are slow', async () => {
      const slow = service({
        findHotelByAssistantPhone: () =>
          new Promise((resolve) => setTimeout(() => resolve(HOTEL), 1200)),
        repository: {
          ...repository,
          findByHotelAndPhone: () => new Promise(() => {}),
        } as unknown as GuestMemoryRepository,
      });
      const started = Date.now();
      const response = await slow.answerAssistantRequest(request());
      expect(Date.now() - started).toBeLessThan(
        ASSISTANT_REQUEST_DEADLINE_MS + 200,
      );
      expect(response.assistantId).toBe('assistant-haven');
      expect(response.assistantOverrides.variableValues.guest_memory).toBe('');
    });

    it('starts the call without memory when the lookup fails', async () => {
      const failing = service({
        repository: {
          ...repository,
          findByHotelAndPhone: async () => {
            throw new Error('db down');
          },
        } as unknown as GuestMemoryRepository,
      });
      const response = await failing.answerAssistantRequest(request());
      expect(response.assistantId).toBe('assistant-haven');
    });
  });

  describe('memoryTextForGuest', () => {
    it('finds the memory from a 10-digit phone without country code', async () => {
      await service().recordConversation(call({ firstName: 'Laurie' }));
      const result = await service().memoryTextForGuest(
        ASSISTANT_PHONE,
        '5555550142',
      );
      expect(result.guest_first_name).toBe('Laurie');
      expect(result.guest_memory).toContain('Juliet King');
    });

    it('is empty for an unknown hotel number', async () => {
      expect(await service().memoryTextForGuest('18005550000', GUEST)).toEqual({
        guest_memory: '',
        guest_first_name: '',
      });
    });
  });

  describe('forgetGuest and getMemory', () => {
    it('forgets one guest', async () => {
      await service().recordConversation(call());
      expect((await service().getMemory(HOTEL_ID, GUEST))?.text).toContain(
        'Returning guest.',
      );
      expect(await service().forgetGuest(HOTEL_ID, GUEST)).toBe(true);
      expect(await service().getMemory(HOTEL_ID, GUEST)).toBeNull();
      expect(await service().forgetGuest(HOTEL_ID, GUEST)).toBe(false);
    });
  });

  describe('backfillHotel', () => {
    it('builds memories from past calls, once per call', async () => {
      const calls = [
        {
          phone: '15555550142',
          id: 'b1',
          at: '2026-11-20T15:00:00Z',
          summary: 'First call.',
        },
        {
          phone: '15555550142',
          id: 'b2',
          at: '2026-11-21T15:00:00Z',
          summary: 'Second call.',
        },
        {
          phone: 'Anonymous',
          id: 'b3',
          at: '2026-11-22T15:00:00Z',
          summary: 'Withheld.',
        },
        {
          phone: '15555550777',
          id: 'b4',
          at: '2024-01-01T15:00:00Z',
          summary: 'Too old.',
        },
      ];
      for (const c of calls) {
        await ctx.knex('sessions').insert({
          id: randomUUID(),
          external_provider_id: c.id,
          caller_phone_number: c.phone,
          assistant_phone_number: ASSISTANT_PHONE,
          session_status: 'ended',
          session_type: 'CALL',
          hotel_id: HOTEL_ID,
          created_at: new Date(c.at),
          updated_at: new Date(c.at),
        });
        const session = await ctx
          .knex('sessions')
          .where({ external_provider_id: c.id })
          .first();
        await ctx.knex('conversations').insert({
          id: randomUUID(),
          phone_number: c.phone,
          started_at: new Date(c.at),
          ended_at: new Date(c.at),
          summary: c.summary,
          conversation_session_id: session.id,
          hotel_id: HOTEL_ID,
          created_at: new Date(c.at),
          updated_at: new Date(c.at),
        });
      }
      customerName = { first_name: 'Laurie', last_name: null };

      expect(await service().backfillHotel(HOTEL_ID, 365)).toBe(1);
      expect(await service().backfillHotel(HOTEL_ID, 365)).toBe(1);
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved?.contact_count).toBe(2);
      expect(saved?.contacts.map((c) => c.summary)).toEqual([
        'Second call.',
        'First call.',
      ]);
      expect(saved?.first_name).toBe('Laurie');
    });

    it('does nothing when memory is off', async () => {
      config = { enabled: false };
      expect(await service().backfillHotel(HOTEL_ID, 365)).toBe(0);
    });
  });

  describe('review fixes', () => {
    it('never remembers the hotel calling its own number', async () => {
      await service().recordConversation(
        call({ guestPhone: `+${ASSISTANT_PHONE}` }),
      );
      expect(
        await repository.findByHotelAndPhone(HOTEL_ID, ASSISTANT_PHONE),
      ).toBeNull();
    });

    it("leaves the guest's current text thread out of the text agent's memory", async () => {
      await service().recordGuestTexts({
        hotelId: HOTEL_ID,
        sessionId: 'sms-1',
        sessionType: SessionType.SMS,
        guestPhone: '15555550142',
        at: new Date('2026-12-03T17:55:00Z'),
        messages: ['Hi, do you have rooms tonight?'],
      });
      const forText = await service().memoryTextForGuest(
        ASSISTANT_PHONE,
        GUEST,
        'SMS',
      );
      expect(forText.guest_memory).toBe('');
      const atCallStart = await service().answerAssistantRequest({
        phoneNumber: { number: `+${ASSISTANT_PHONE}` },
        customer: { number: GUEST },
      });
      expect(
        atCallStart.assistantOverrides.variableValues.guest_memory,
      ).toContain('rooms tonight');
    });

    it('hides numbers the guest texted', async () => {
      await service().recordGuestTexts({
        hotelId: HOTEL_ID,
        sessionId: 'sms-1',
        sessionType: SessionType.SMS,
        guestPhone: '15555550142',
        at: new Date('2026-12-03T10:00:00Z'),
        messages: ['My card is 4242424242424242'],
      });
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved?.contacts[0].summary).toBe(
        'Guest wrote: "My card is [number]"',
      );
    });

    it('lets staff look up and forget a guest by a 10-digit phone', async () => {
      await service().recordConversation(call());
      expect(
        await service().getMemory(HOTEL_ID, '(555) 555-0142'),
      ).not.toBeNull();
      expect(await service().forgetGuest(HOTEL_ID, '(555) 555-0142')).toBe(
        true,
      );
    });

    it('never turns a web-chat id into a phone for the text agent', async () => {
      await service().recordConversation(call());
      expect(
        (
          await service().memoryTextForGuest(
            ASSISTANT_PHONE,
            '5555550142-ab-1c',
            'CHAT',
          )
        ).guest_memory,
      ).toBe('');
    });

    it('keeps answering with the last known hotel settings when a refresh fails', async () => {
      let fail = false;
      const svc = service({
        findHotelByAssistantPhone: async (phone) => {
          if (fail) throw new Error('db down');
          return phone === ASSISTANT_PHONE ? HOTEL : null;
        },
      });
      const request = {
        phoneNumber: { number: `+${ASSISTANT_PHONE}` },
        customer: { number: GUEST },
      };
      await svc.answerAssistantRequest(request);
      fail = true;
      const realNow = Date.now;
      Date.now = () => realNow() + 2 * 60 * 1000;
      try {
        const response = await svc.answerAssistantRequest(request);
        expect(response.assistantId).toBe('assistant-haven');
      } finally {
        Date.now = realNow;
      }
    });

    it('can run the backfill twice without counting calls twice, keeping live texts', async () => {
      for (const [i, at] of [
        '2026-11-20T15:00:00Z',
        '2026-11-21T15:00:00Z',
      ].entries()) {
        const sid = randomUUID();
        await ctx.knex('sessions').insert({
          id: sid,
          external_provider_id: `bf${i}`,
          caller_phone_number: '15555550142',
          assistant_phone_number: ASSISTANT_PHONE,
          session_status: 'ended',
          session_type: 'CALL',
          hotel_id: HOTEL_ID,
          created_at: new Date(at),
          updated_at: new Date(at),
        });
        await ctx.knex('conversations').insert({
          id: randomUUID(),
          phone_number: '15555550142',
          started_at: new Date(at),
          ended_at: new Date(at),
          summary: `Call ${i}.`,
          conversation_session_id: sid,
          hotel_id: HOTEL_ID,
          created_at: new Date(at),
          updated_at: new Date(at),
        });
      }
      await service().recordGuestTexts({
        hotelId: HOTEL_ID,
        sessionId: 'sms-9',
        sessionType: SessionType.SMS,
        guestPhone: '15555550142',
        at: new Date('2026-12-01T12:00:00Z'),
        messages: ['Thanks!'],
      });
      await service().backfillHotel(HOTEL_ID, 365);
      await service().backfillHotel(HOTEL_ID, 365);
      const saved = await repository.findByHotelAndPhone(
        HOTEL_ID,
        '15555550142',
      );
      expect(saved?.contact_count).toBe(3);
      expect(saved?.contacts.map((c) => c.channel)).toEqual([
        'SMS',
        'CALL',
        'CALL',
      ]);
    });
  });

  describe('deleteExpiredMemories', () => {
    const OTHER_HOTEL = '22222222-2222-2222-2222-222222222222';
    const saved = (hotelId: string, phone: string, lastContact: string) =>
      repository.upsert({
        id: randomUUID(),
        hotel_id: hotelId,
        phone_number: phone,
        first_name: null,
        last_name: null,
        contacts: [],
        contact_count: 1,
        last_contact_at: new Date(lastContact),
        created_at: new Date(lastContact),
        updated_at: new Date(lastContact),
      });

    it("deletes silent guests at every hotel, by each hotel's retention period", async () => {
      await saved(HOTEL_ID, '15555550001', '2025-11-01T00:00:00Z');
      await saved(HOTEL_ID, '15555550002', '2026-10-01T00:00:00Z');
      await saved(OTHER_HOTEL, '15555550003', '2026-10-01T00:00:00Z');
      await saved(OTHER_HOTEL, '15555550004', '2026-11-30T00:00:00Z');
      const sweep = service({
        loadConfig: async (hotelId) =>
          hotelId === OTHER_HOTEL
            ? { enabled: false, retention_days: 30 }
            : { enabled: true },
      });

      expect(await sweep.deleteExpiredMemories()).toEqual({
        deleted: 2,
        failedHotelIds: [],
      });
      const left = async (hotelId: string, phone: string) =>
        Boolean(await repository.findByHotelAndPhone(hotelId, phone));
      expect(await left(HOTEL_ID, '15555550001')).toBe(false);
      expect(await left(HOTEL_ID, '15555550002')).toBe(true);
      expect(await left(OTHER_HOTEL, '15555550003')).toBe(false);
      expect(await left(OTHER_HOTEL, '15555550004')).toBe(true);
    });

    it('keeps sweeping the other hotels when one fails', async () => {
      await saved(HOTEL_ID, '15555550001', '2025-11-01T00:00:00Z');
      await saved(OTHER_HOTEL, '15555550003', '2025-11-01T00:00:00Z');
      const sweep = service({
        loadConfig: async (hotelId) => {
          if (hotelId === OTHER_HOTEL) throw new Error('db down');
          return { enabled: true };
        },
      });

      expect(await sweep.deleteExpiredMemories()).toEqual({
        deleted: 1,
        failedHotelIds: [OTHER_HOTEL],
      });
      expect(
        await repository.findByHotelAndPhone(OTHER_HOTEL, '15555550003'),
      ).not.toBeNull();
    });
  });
});
