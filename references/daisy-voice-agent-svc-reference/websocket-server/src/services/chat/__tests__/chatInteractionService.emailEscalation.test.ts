const mockPost = jest.fn();
const mockGetSessionById = jest.fn();

jest.mock('@/utils/httpClient', () => ({
  createHttpClient: jest.fn(() => ({
    get: jest.fn(),
    post: mockPost,
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  })),
}));

jest.mock('@/utils/kpiLogger', () => ({
  ...jest.requireActual('@/utils/kpiLogger'),
  logKpi: jest.fn(),
}));

jest.mock('@/config', () => ({
  __esModule: true,
  default: {
    ...jest.requireActual('@/config').default,
    SUPPORT_OPS_API_KEY: 'support-ops-token',
  },
}));

jest.mock('@/services/session/SessionService', () => ({
  __esModule: true,
  default: { getSessionById: mockGetSessionById },
}));

import { EMAIL_SEND_CLAIM_LEASE_MS } from '@/constants/emailEscalation';
import { EscalationStatus } from '@/dtos/enum/EscalationStatus';
import { SessionType } from '@/dtos/enum/SessionType';
import { Escalation } from '@/models/Escalations';
import { Hotel } from '@/models/Hotel';
import { HotelRepository } from '@/repositories/HotelRepository';
import { ChatInteractionService } from '@/services/chat/chatInteractionService';
import { EscalationService } from '@/services/escalation/escalationService';
import { HotelConfigurationService } from '@/services/hotelConfiguration/hotelConfigurationService';
import { AxiosError, AxiosHeaders } from 'axios';

const AGENT_URL =
  'https://support-ops.example.com/webhook/sms/manager-escalation-response';
const ESCALATION_ID = '3f2b8c1e-5d47-4a9b-8e21-0c6f7a9d1b34';
const HOTEL = {
  id: 'hotel-1',
  name: 'Test Hotel',
  assistant_phone_number: '15551234567',
  sms_number: '15557654321',
} as Hotel;
const ESCALATION = {
  id: ESCALATION_ID,
  hotel_id: 'hotel-1',
  phone_number: 'thread-1',
  status: EscalationStatus.OPEN,
  session_id: 'session-1',
} as Escalation;
const AGENT_PAYLOAD = {
  customer_phone_number: 'thread-1',
  assistant_phone_number: '+15551234567',
  assistant_sms_number: '+15557654321',
  manager_response: 'Yes, late checkout is fine',
  hotel_name: 'Test Hotel',
  session_type: 'EMAIL',
  escalation_id: ESCALATION_ID,
};
const ALREADY_ANSWERED_BODY = {
  statusCode: 409,
  error: 'Conflict',
  message: 'This email is no longer waiting for an answer.',
  code: 'already_answered',
};
const CARD_TEXT =
  'Confirm your message:\n\nGuest: jane@example.com\nSubject: Re: Late checkout\n────────MESSAGE────────\nHi Jane, late checkout is fine.\n────────MESSAGE────────';
const CARD_TEXT_WITHOUT_DETAILS =
  'Confirm your message:\n\nGuest: thread-1\n────────MESSAGE────────\nHi Jane, late checkout is fine.\n────────MESSAGE────────';

function createHarness() {
  const escalationService = {
    findEscalationByExternalMessageId: jest.fn().mockResolvedValue(ESCALATION),
    findEscalationById: jest.fn().mockResolvedValue(ESCALATION),
    updateEscalation: jest.fn().mockResolvedValue(undefined),
    transitionEscalationStatus: jest.fn().mockResolvedValue(ESCALATION),
  };
  const hotelConfigurationService = {
    getHotelConfigurationByHotelId: jest
      .fn()
      .mockResolvedValue({ escalation_agent_url: AGENT_URL }),
  };
  const service = new ChatInteractionService(
    {} as HotelRepository,
    hotelConfigurationService as unknown as HotelConfigurationService,
    escalationService as unknown as EscalationService,
  );
  return { service, escalationService, hotelConfigurationService };
}

function axiosErrorWithStatus(
  status: number,
  data: unknown = { message: 'nope' },
): AxiosError {
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    undefined,
    undefined,
    {
      status,
      statusText: 'Error',
      data,
      headers: {},
      config: { headers: new AxiosHeaders() },
    },
  );
}

beforeEach(() => {
  mockPost.mockReset();
  mockGetSessionById.mockReset().mockResolvedValue({
    id: 'session-1',
    session_type: SessionType.EMAIL,
  });
});

describe('ChatInteractionService.buildEmailEscalationReplyCard', () => {
  const build = (service: ChatInteractionService) =>
    service.buildEmailEscalationReplyCard({
      hotel: HOTEL,
      externalMessageId: '500',
      text: 'Yes, late checkout is fine',
    });

  it('asks the agent to preview and returns the preview with Send and Resolve Silently', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockResolvedValue({
      status: 200,
      data: {
        preview: 'Hi Jane, late checkout is fine.',
        to: 'jane@example.com',
        subject: 'Re: Late checkout',
      },
    });

    const card = await build(service);

    expect(
      escalationService.findEscalationByExternalMessageId,
    ).toHaveBeenCalledWith('500', 'hotel-1');
    expect(mockPost).toHaveBeenCalledWith(
      `${AGENT_URL}/preview`,
      AGENT_PAYLOAD,
      expect.objectContaining({
        headers: expect.objectContaining({ token: 'support-ops-token' }),
        timeout: 30000,
      }),
    );
    expect(card).toEqual({
      message: CARD_TEXT,
      actions: [
        [{ text: '📤 Send', data: `esc_send:${ESCALATION_ID}` }],
        [
          {
            text: '🔕 Resolve Silently',
            data: `esc_silent:${ESCALATION_ID}`,
          },
        ],
      ],
    });
  });

  it('shows the escalation contact and no subject when the agent gives only the preview', async () => {
    const { service } = createHarness();
    mockPost.mockResolvedValue({
      status: 200,
      data: { preview: 'Hi Jane, late checkout is fine.' },
    });

    const card = await build(service);

    expect(card?.message).toBe(CARD_TEXT_WITHOUT_DETAILS);
  });

  it.each([
    ['there is no escalation behind the message', null],
    [
      'the escalation has no session',
      { ...ESCALATION, session_id: '' } as Escalation,
    ],
  ])('returns null when %s', async (_name, escalation) => {
    const { service, escalationService } = createHarness();
    escalationService.findEscalationByExternalMessageId.mockResolvedValue(
      escalation,
    );

    expect(await build(service)).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('returns null for an SMS escalation so its reply keeps going straight to the guest', async () => {
    const { service } = createHarness();
    mockGetSessionById.mockResolvedValue({
      id: 'session-1',
      session_type: SessionType.SMS,
    });

    expect(await build(service)).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it.each([
    ['the agent fails', () => mockPost.mockRejectedValue(new Error('down'))],
    [
      'the agent returns no preview',
      () => mockPost.mockResolvedValue({ status: 200, data: {} }),
    ],
  ])('returns a card without buttons when %s', async (_name, arrange) => {
    const { service } = createHarness();
    arrange();

    const card = await build(service);

    expect(card?.message).toContain('Could not prepare the preview');
    expect(card?.actions).toBeUndefined();
  });

  it('closes the escalation and says so when the agent reports the email was already answered', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(
      axiosErrorWithStatus(409, ALREADY_ANSWERED_BODY),
    );

    const card = await build(service);

    expect(card?.message).toBe(
      'ℹ️ This email was already answered, so nothing was sent.',
    );
    expect(card?.actions).toBeUndefined();
    expect(escalationService.transitionEscalationStatus).toHaveBeenCalledWith(
      ESCALATION_ID,
      [EscalationStatus.OPEN],
      EscalationStatus.DONE,
      expect.any(Date),
    );
  });

  it('lets the close take over a claim older than the send lease, the same cutoff a Send uses', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(
      axiosErrorWithStatus(409, ALREADY_ANSWERED_BODY),
    );
    const before = Date.now();

    await build(service);

    const cutoff = escalationService.transitionEscalationStatus.mock
      .calls[0][3] as Date;
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(
      before - EMAIL_SEND_CLAIM_LEASE_MS,
    );
    expect(cutoff.getTime()).toBeLessThanOrEqual(
      Date.now() - EMAIL_SEND_CLAIM_LEASE_MS,
    );
  });

  it.each([
    ['a 409 without the already_answered code', axiosErrorWithStatus(409)],
    [
      'another status that carries the code',
      axiosErrorWithStatus(404, ALREADY_ANSWERED_BODY),
    ],
  ])(
    'keeps the failure message and leaves the escalation alone for %s',
    async (_name, error) => {
      const { service, escalationService } = createHarness();
      mockPost.mockRejectedValue(error);

      const card = await build(service);

      expect(card?.message).toContain('Could not prepare the preview');
      expect(
        escalationService.transitionEscalationStatus,
      ).not.toHaveBeenCalled();
    },
  );

  it('still answers that the email was already answered when the escalation cannot be closed', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(
      axiosErrorWithStatus(409, ALREADY_ANSWERED_BODY),
    );
    escalationService.transitionEscalationStatus.mockRejectedValue(
      new Error('db down'),
    );

    const card = await build(service);

    expect(card?.message).toContain('already answered');
  });

  it('returns a card without buttons when the hotel has no escalation agent URL', async () => {
    const { service, hotelConfigurationService } = createHarness();
    hotelConfigurationService.getHotelConfigurationByHotelId.mockResolvedValue(
      {},
    );

    const card = await build(service);

    expect(card?.actions).toBeUndefined();
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('ChatInteractionService.handleEmailEscalationAction', () => {
  const act = (
    service: ChatInteractionService,
    action: 'esc_send' | 'esc_silent',
    cardText = CARD_TEXT,
  ) =>
    service.handleEmailEscalationAction({
      hotel: HOTEL,
      action,
      escalationId: ESCALATION_ID,
      cardText,
    });

  it('claims the escalation, sends the previewed text to the agent, marks it DONE and shows what was sent', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockResolvedValue({ status: 200 });

    const ui = await act(service, 'esc_send');

    expect(mockPost).toHaveBeenCalledWith(
      AGENT_URL,
      {
        ...AGENT_PAYLOAD,
        manager_response: 'Hi Jane, late checkout is fine.',
        final_message: 'Hi Jane, late checkout is fine.',
      },
      expect.objectContaining({
        headers: expect.objectContaining({ token: 'support-ops-token' }),
      }),
    );
    expect(
      escalationService.transitionEscalationStatus,
    ).toHaveBeenNthCalledWith(
      1,
      ESCALATION_ID,
      [EscalationStatus.OPEN],
      EscalationStatus.IN_PROGRESS,
      expect.any(Date),
    );
    expect(
      escalationService.transitionEscalationStatus,
    ).toHaveBeenNthCalledWith(
      2,
      ESCALATION_ID,
      [EscalationStatus.IN_PROGRESS],
      EscalationStatus.DONE,
    );
    expect(ui).toEqual({ text: '✅ Sent:\n\nHi Jane, late checkout is fine.' });
  });

  it('sends only the previewed text, not the To and Subject lines above it', async () => {
    const { service } = createHarness();
    mockPost.mockResolvedValue({ status: 200 });

    await act(service, 'esc_send', CARD_TEXT);

    expect(mockPost).toHaveBeenCalledWith(
      AGENT_URL,
      expect.objectContaining({
        final_message: 'Hi Jane, late checkout is fine.',
      }),
      expect.anything(),
    );
  });

  it('does not reach the agent when another click already holds the escalation', async () => {
    const { service, escalationService } = createHarness();
    escalationService.transitionEscalationStatus.mockResolvedValue(null);
    escalationService.findEscalationById.mockResolvedValue({
      ...ESCALATION,
      status: EscalationStatus.IN_PROGRESS,
    });

    const ui = await act(service, 'esc_send');

    expect(ui).toEqual({ text: '⏳ A reply is already being sent.' });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('does not send to an escalation that is already DONE', async () => {
    const { service, escalationService } = createHarness();
    escalationService.transitionEscalationStatus.mockResolvedValue(null);
    escalationService.findEscalationById.mockResolvedValue({
      ...ESCALATION,
      status: EscalationStatus.DONE,
    });

    const ui = await act(service, 'esc_send');

    expect(ui.text).toContain('already handled');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('lets only one of two concurrent Sends reach the agent', async () => {
    const { service, escalationService } = createHarness();
    escalationService.transitionEscalationStatus
      .mockResolvedValueOnce(ESCALATION)
      .mockResolvedValueOnce(null);
    escalationService.findEscalationById.mockResolvedValue({
      ...ESCALATION,
      status: EscalationStatus.IN_PROGRESS,
    });
    mockPost.mockResolvedValue({ status: 200 });

    await Promise.all([act(service, 'esc_send'), act(service, 'esc_send')]);

    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('asks for a new reply and reopens the escalation when the agent says the preview is out of date', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(axiosErrorWithStatus(409));

    const ui = await act(service, 'esc_send');

    expect(ui.text).toContain('out of date');
    expect(ui.actions).toBeUndefined();
    expect(
      escalationService.transitionEscalationStatus,
    ).toHaveBeenLastCalledWith(
      ESCALATION_ID,
      [EscalationStatus.IN_PROGRESS],
      EscalationStatus.OPEN,
    );
  });

  it('closes the escalation, does not reopen it, and says so when the agent reports the email was already answered', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(
      axiosErrorWithStatus(409, ALREADY_ANSWERED_BODY),
    );

    const ui = await act(service, 'esc_send');

    expect(ui.text).toBe(
      'ℹ️ This email was already answered, so nothing was sent.',
    );
    expect(ui.actions).toBeUndefined();
    expect(
      escalationService.transitionEscalationStatus,
    ).toHaveBeenLastCalledWith(
      ESCALATION_ID,
      [EscalationStatus.IN_PROGRESS],
      EscalationStatus.DONE,
      undefined,
    );
    expect(
      escalationService.transitionEscalationStatus,
    ).not.toHaveBeenCalledWith(
      ESCALATION_ID,
      [EscalationStatus.IN_PROGRESS],
      EscalationStatus.OPEN,
    );
  });

  it('reopens the escalation and keeps the buttons and the previewed text when sending fails, without stacking warnings', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(axiosErrorWithStatus(500));

    const first = await act(service, 'esc_send');
    const second = await act(service, 'esc_send', first.text);

    expect(first.text).toContain('Could not send the reply');
    expect(first.text).toContain(CARD_TEXT);
    expect(first.actions?.[0][0].data).toBe(`esc_send:${ESCALATION_ID}`);
    expect(second.text).toBe(first.text);
    expect(escalationService.transitionEscalationStatus).toHaveBeenCalledWith(
      ESCALATION_ID,
      [EscalationStatus.IN_PROGRESS],
      EscalationStatus.OPEN,
    );
    expect(
      escalationService.transitionEscalationStatus,
    ).not.toHaveBeenCalledWith(
      ESCALATION_ID,
      [EscalationStatus.IN_PROGRESS],
      EscalationStatus.DONE,
    );
  });

  it('still shows the failure when the escalation cannot be reopened', async () => {
    const { service, escalationService } = createHarness();
    mockPost.mockRejectedValue(axiosErrorWithStatus(500));
    escalationService.transitionEscalationStatus
      .mockResolvedValueOnce(ESCALATION)
      .mockRejectedValueOnce(new Error('db down'));

    const ui = await act(service, 'esc_send');

    expect(ui.text).toContain('Could not send the reply');
  });

  it('does not claim the escalation when the card text cannot be read', async () => {
    const { service, escalationService } = createHarness();

    await act(service, 'esc_send', 'something else');

    expect(escalationService.transitionEscalationStatus).not.toHaveBeenCalled();
  });

  it('resolves silently: claims the escalation as DONE and never calls the agent', async () => {
    const { service, escalationService } = createHarness();

    const ui = await act(service, 'esc_silent');

    expect(mockPost).not.toHaveBeenCalled();
    expect(escalationService.transitionEscalationStatus).toHaveBeenCalledWith(
      ESCALATION_ID,
      [EscalationStatus.OPEN],
      EscalationStatus.DONE,
      expect.any(Date),
    );
    expect(ui.text).toContain('Resolved without replying');
  });

  it('does not report a silent resolve while a Send holds the escalation', async () => {
    const { service, escalationService } = createHarness();
    escalationService.transitionEscalationStatus.mockResolvedValue(null);
    escalationService.findEscalationById.mockResolvedValue({
      ...ESCALATION,
      status: EscalationStatus.IN_PROGRESS,
    });

    const ui = await act(service, 'esc_silent');

    expect(ui).toEqual({ text: '⏳ A reply is already being sent.' });
  });

  it('says so when the escalation was already resolved', async () => {
    const { service, escalationService } = createHarness();
    escalationService.transitionEscalationStatus.mockResolvedValue(null);
    escalationService.findEscalationById.mockResolvedValue({
      ...ESCALATION,
      status: EscalationStatus.DONE,
    });

    const ui = await act(service, 'esc_silent');

    expect(ui.text).toContain('already handled');
  });

  it('does not act on an escalation of another hotel or one that does not exist', async () => {
    const { service, escalationService } = createHarness();

    escalationService.findEscalationById.mockResolvedValue({
      ...ESCALATION,
      hotel_id: 'hotel-2',
    });
    expect((await act(service, 'esc_send')).text).toContain('not found');

    escalationService.findEscalationById.mockResolvedValue(null);
    expect((await act(service, 'esc_silent')).text).toContain('not found');

    expect(mockPost).not.toHaveBeenCalled();
    expect(escalationService.transitionEscalationStatus).not.toHaveBeenCalled();
  });

  it('does not send when the card text cannot be read', async () => {
    const { service } = createHarness();

    const ui = await act(service, 'esc_send', 'something else');

    expect(ui.text).toContain('Could not read this confirmation');
    expect(mockPost).not.toHaveBeenCalled();
  });
});
