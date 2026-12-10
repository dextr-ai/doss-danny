/* global describe, expect, it, jest, beforeEach */
import { SessionType } from '@/dtos/enum/SessionType';
import { BadRequestError } from '@/errors/BadRequestError';
import { NoDataError } from '@/errors/NoDataError';
import { GuestMessageError } from '@/guestMessages/contracts';
import {
  GuestMessageService,
  GuestMessageServiceDeps,
  parseDryRun,
  parseText,
} from '@/guestMessages/guestMessageService';
import { Session } from '@/models/Session';

const HOTEL = 'a0000000-0000-4000-8000-000000000001';
const OTHER_HOTEL = 'b0000000-0000-4000-8000-000000000002';
const SMS = '00000000-0000-4000-8000-000000000006';
const NOW = new Date('2026-11-27T12:00:00Z');

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: SMS,
    hotel_id: HOTEL,
    session_type: SessionType.SMS,
    session_status: 'in-progress',
    caller_phone_number: '15550006',
    ...overrides,
  } as Session;
}

function setup(overrides: Partial<GuestMessageServiceDeps> = {}) {
  const sendReply = jest.fn(async () => undefined);
  const deps: GuestMessageServiceDeps = {
    findSession: jest.fn(async (id: string) => (id === SMS ? session() : null)),
    findHotel: jest.fn(async () => ({
      id: HOTEL,
      name: 'The Windmoor',
      sms_number: '+18285550100',
    })),
    sendReply,
    now: () => NOW,
    ...overrides,
  };
  return { service: new GuestMessageService(deps), sendReply };
}

const input = (extra: Record<string, unknown> = {}) => ({
  hotelId: HOTEL,
  conversationId: SMS,
  body: { text: ' Your room is ready ' },
  dryRun: undefined,
  ...extra,
});

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(GuestMessageError);
  const { status, code } = error as GuestMessageError;
  return { status, code };
}

describe('GuestMessageService.send', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('sends through the inbox reply path', async () => {
    const result = await ctx.service.send(input());

    expect(ctx.sendReply).toHaveBeenCalledWith(
      HOTEL,
      SMS,
      'Your room is ready',
    );
    expect(result).toEqual({
      kind: 'sent',
      data: {
        conversation_id: SMS,
        channel: 'sms',
        text: 'Response from the manager at The Windmoor: Your room is ready',
        sent_at: NOW.toISOString(),
      },
    });
  });

  it('dry_run returns the exact text and sends nothing', async () => {
    const result = await ctx.service.send(input({ dryRun: 'true' }));
    expect(result).toEqual({
      kind: 'preview',
      data: {
        dry_run: true,
        conversation_id: SMS,
        channel: 'sms',
        text: 'Response from the manager at The Windmoor: Your room is ready',
      },
    });
    expect(ctx.sendReply).not.toHaveBeenCalled();
  });

  it("maps the inbox send's own refusals to 404 / 409", async () => {
    const noConversation = setup({
      sendReply: jest.fn(async () => {
        throw new NoDataError('No conversation found for this session');
      }),
    });
    expect(await refusal(noConversation.service.send(input()))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
    const endedMeanwhile = setup({
      sendReply: jest.fn(async () => {
        throw new BadRequestError('Session has ended');
      }),
    });
    expect(await refusal(endedMeanwhile.service.send(input()))).toMatchObject({
      status: 409,
      code: 'conversation_closed',
    });
  });

  it('a Twilio failure stays an error (500 in the controller)', async () => {
    const twilioDown = setup({
      sendReply: jest.fn(async () => {
        throw new Error('Twilio 503');
      }),
    });
    await expect(twilioDown.service.send(input())).rejects.toThrow(
      'Twilio 503',
    );
  });

  it.each([
    [
      'an unknown id',
      { conversationId: '00000000-0000-4000-8000-000000000099' },
    ],
    ['a malformed id', { conversationId: 'not-a-uuid' }],
  ])('404 for %s', async (_label, extra) => {
    expect(await refusal(ctx.service.send(input(extra)))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });

  it('404 for another hotel conversation or a call; 422 for chat and email; 409 when ended', async () => {
    const cases: Array<[Partial<Session>, number, string]> = [
      [{ hotel_id: OTHER_HOTEL }, 404, 'not_found'],
      [{ session_type: SessionType.CALL }, 404, 'not_found'],
      [{ session_type: SessionType.CHAT }, 422, 'channel_not_supported'],
      [{ session_type: SessionType.EMAIL }, 422, 'channel_not_supported'],
      [{ session_status: 'ended' }, 409, 'conversation_closed'],
    ];
    for (const [overrides, status, code] of cases) {
      const local = setup({
        findSession: jest.fn(async () => session(overrides)),
      });
      expect(await refusal(local.service.send(input()))).toMatchObject({
        status,
        code,
      });
      expect(local.sendReply).not.toHaveBeenCalled();
    }
  });

  it('409 when the hotel has no SMS number; 404 when the hotel is gone', async () => {
    const noNumber = setup({
      findHotel: jest.fn(async () => ({
        id: HOTEL,
        name: 'X',
        sms_number: ' ',
      })),
    });
    expect(await refusal(noNumber.service.send(input()))).toMatchObject({
      status: 409,
      code: 'sms_not_configured',
    });
    const gone = setup({ findHotel: jest.fn(async () => null) });
    expect(await refusal(gone.service.send(input()))).toMatchObject({
      status: 404,
      code: 'not_found',
    });
  });
});

describe('request parsing', () => {
  it('parseText trims and bounds the text', () => {
    expect(parseText({ text: '  hi  ' })).toBe('hi');
    expect(parseText({ text: 'x'.repeat(3200) })).toHaveLength(3200);
    for (const body of [
      undefined,
      null,
      [],
      'hi',
      { text: 3 },
      { text: '   ' },
      { text: 'x'.repeat(3201) },
      { message: 'hi' },
    ]) {
      expect(() => parseText(body)).toThrow(GuestMessageError);
    }
  });

  it('parseDryRun takes only true or false', () => {
    expect(parseDryRun(undefined)).toBe(false);
    expect(parseDryRun('true')).toBe(true);
    expect(parseDryRun('false')).toBe(false);
    for (const value of ['1', 'yes', 'TRUE', ['true', 'true']]) {
      expect(() => parseDryRun(value)).toThrow(GuestMessageError);
    }
  });
});
