/* global beforeEach, describe, expect, it, jest */
const mockPost = jest.fn();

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

jest.mock('@/config', () => ({
  __esModule: true,
  default: {
    ...jest.requireActual('@/config').default,
    HOTEL_MULTIPLE_PHONE_NUMBER_CONFIG: {
      '18284922299': {
        primaryNumber: '+18285550111',
        secondaryNumber: '+18285550111',
      },
    },
  },
}));

import { CallTransferRequest } from '@/models/request/EndOfCallReport';
import { VapiWebhookService } from '../vapi.webhook.service';

const CONTROL_URL =
  'https://phone-call-websocket.aws-us-west-2-backend-production1.vapi.ai/call-1/control';
const ASSISTANT_NUMBER = '+18284922299';
const MANAGER_NUMBER = '+18285550100';
const LEGACY_ENV_NUMBER = '+18285550111';

const DEFAULT_DESTINATION = {
  type: 'number',
  number: MANAGER_NUMBER,
  message: 'You have an escalation call.',
  transferPlan: { mode: 'warm-transfer-say-message' },
};

function buildService(callForwardingConfiguration: unknown): {
  service: VapiWebhookService;
  getHotelConfigurationByHotelId: jest.Mock;
} {
  const getHotelByAssistantPhoneNumber = jest.fn().mockResolvedValue({
    id: 'hotel-1',
    name: 'Test Hotel',
    timezone: 'America/New_York',
  });
  const getHotelConfigurationByHotelId = jest.fn().mockResolvedValue({
    hotel_id: 'hotel-1',
    call_forwarding_configuration: callForwardingConfiguration,
  });
  const service = new VapiWebhookService({
    assistantServerToken: 'test-server-token',
    conversationService: {} as never,
    sessionService: {} as never,
    roomReservationService: {} as never,
    escalationService: {} as never,
    hotelService: { getHotelByAssistantPhoneNumber } as never,
    notificationFactory: {} as never,
    smsService: {} as never,
    discountService: {} as never,
    hotelConfigurationService: { getHotelConfigurationByHotelId } as never,
    followupPaymentLinkService: {} as never,
  });
  return { service, getHotelConfigurationByHotelId };
}

function transferRequest(): CallTransferRequest {
  return {
    message: {
      type: 'transfer-destination-request',
      call: { id: 'call-1', monitor: { controlUrl: CONTROL_URL } },
      phoneNumber: { number: ASSISTANT_NUMBER },
    },
  } as unknown as CallTransferRequest;
}

function forwardingConfig(transferFallback?: unknown): unknown {
  return {
    enabled: true,
    default_phone_number: MANAGER_NUMBER,
    rules: [],
    ...(transferFallback !== undefined && {
      transfer_fallback: transferFallback,
    }),
  };
}

function experimentalDestination(number: string, fallbackMessage: string) {
  return {
    type: 'number',
    number,
    message: '',
    transferPlan: {
      mode: 'warm-transfer-experimental',
      transferAssistant: {
        firstMessage:
          'You have an escalation call from a guest. Connecting you now.',
        firstMessageMode: 'assistant-speaks-first',
        maxDurationSeconds: 120,
        silenceTimeoutSeconds: 30,
        assistantHooksInheritEnabled: false,
        model: {
          provider: 'openai',
          model: 'gpt-4o',
          messages: [
            {
              role: 'system',
              content: expect.stringMatching(
                /never to the guest[\s\S]*call transferSuccessful right away[\s\S]*transferCancel only if you reach voicemail/,
              ),
            },
          ],
        },
      },
      fallbackPlan: { message: fallbackMessage, endCallEnabled: false },
    },
  };
}

const DEFAULT_FALLBACK_MESSAGE =
  "I'm sorry, the manager couldn't pick up right now. I can take a message and pass it on so they can call you back. What would you like me to tell them?";

describe('VapiWebhookService transfer destination', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPost.mockResolvedValue({ data: {} });
  });

  describe('without transfer_fallback (every hotel today)', () => {
    it.each([
      ['not set', undefined],
      ['null', null],
      ['switched off', { enabled: false, message: 'Not used' }],
      ['on only as the string "true"', { enabled: 'true' }],
    ])(
      'sends the unchanged warm-transfer-say-message transfer when transfer_fallback is %s',
      async (_label, transferFallback) => {
        const { service } = buildService(forwardingConfig(transferFallback));

        await service.handleTransferDestinationRequest(transferRequest());

        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(mockPost).toHaveBeenCalledWith(`${CONTROL_URL}/control`, {
          type: 'transfer',
          destination: DEFAULT_DESTINATION,
          content: 'Transferring your call now.',
        });
      },
    );

    it('sends the unchanged transfer when the hotel has no call forwarding configuration', async () => {
      const { service } = buildService(null);

      await service.handleTransferDestinationRequest(transferRequest());

      expect(mockPost).toHaveBeenCalledWith(`${CONTROL_URL}/control`, {
        type: 'transfer',
        destination: { ...DEFAULT_DESTINATION, number: LEGACY_ENV_NUMBER },
        content: 'Transferring your call now.',
      });
    });
  });

  describe('with transfer_fallback on', () => {
    it.each([
      ['an object', (config: unknown) => config],
      ['a JSON string', (config: unknown) => JSON.stringify(config)],
    ])(
      'holds the guest with warm-transfer-experimental and keeps the call going after a failed transfer (configuration stored as %s)',
      async (_label, store) => {
        const { service } = buildService(
          store(forwardingConfig({ enabled: true })),
        );

        await service.handleTransferDestinationRequest(transferRequest());

        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(mockPost).toHaveBeenCalledWith(`${CONTROL_URL}/control`, {
          type: 'transfer',
          destination: experimentalDestination(
            MANAGER_NUMBER,
            DEFAULT_FALLBACK_MESSAGE,
          ),
          content: 'Transferring your call now.',
        });
      },
    );

    it("says the hotel's own fallback message, trimmed", async () => {
      const { service } = buildService(
        forwardingConfig({
          enabled: true,
          message: '  Heather is with another guest. She will call you back.  ',
        }),
      );

      await service.handleTransferDestinationRequest(transferRequest());

      expect(mockPost.mock.calls[0][1].destination).toEqual(
        experimentalDestination(
          MANAGER_NUMBER,
          'Heather is with another guest. She will call you back.',
        ),
      );
    });

    it.each([
      ['blank', '   '],
      ['null', null],
      ['not a string', 42],
    ])(
      'uses the default fallback message when the message is %s',
      async (_label, message) => {
        const { service } = buildService(
          forwardingConfig({ enabled: true, message }),
        );

        await service.handleTransferDestinationRequest(transferRequest());

        expect(
          mockPost.mock.calls[0][1].destination.transferPlan.fallbackPlan,
        ).toEqual({ message: DEFAULT_FALLBACK_MESSAGE, endCallEnabled: false });
      },
    );

    it('applies to a number from the legacy env config too', async () => {
      const { service } = buildService({
        ...(forwardingConfig({ enabled: true }) as object),
        enabled: false,
      });

      await service.handleTransferDestinationRequest(transferRequest());

      expect(mockPost.mock.calls[0][1].destination).toEqual(
        experimentalDestination(LEGACY_ENV_NUMBER, DEFAULT_FALLBACK_MESSAGE),
      );
    });

    it('reads the hotel configuration once per transfer', async () => {
      const { service, getHotelConfigurationByHotelId } = buildService(
        forwardingConfig({ enabled: true }),
      );

      await service.handleTransferDestinationRequest(transferRequest());

      expect(getHotelConfigurationByHotelId).toHaveBeenCalledTimes(1);
      expect(getHotelConfigurationByHotelId).toHaveBeenCalledWith('hotel-1');
    });
  });

  // The named staff transfer is its own Function tool (tool-calls); the
  // manager transfer never reads a name from the request.
  describe('with named_contacts configured', () => {
    const HEATHER = {
      key: 'heather',
      name: 'Heather Hunter',
      phone_number: '+18285550101',
      enabled: true,
    };

    function requestNamingHeather(): CallTransferRequest {
      const request = transferRequest() as unknown as {
        message: Record<string, unknown>;
      };
      request.message.assistant = {
        model: {
          tools: [
            {
              type: 'transferCall',
              function: { name: 'new_transferEscalationToManager' },
            },
          ],
        },
      };
      request.message.artifact = {
        messages: [
          { role: 'user', message: 'Can I speak with Heather?' },
          {
            role: 'tool_calls',
            toolCalls: [
              {
                id: 'call_0',
                type: 'function',
                function: {
                  name: 'new_transferEscalationToManager',
                  arguments: JSON.stringify({ staff_name: 'heather' }),
                },
              },
            ],
          },
        ],
      };
      return request as unknown as CallTransferRequest;
    }

    it.each([
      ['with transfer_fallback on', { enabled: true }, true],
      ['without transfer_fallback', undefined, false],
    ])(
      'still rings the manager on duty, as without them (%s)',
      async (_label, transferFallback, experimental) => {
        const { service } = buildService({
          ...(forwardingConfig(transferFallback) as object),
          named_contacts: [HEATHER],
        });

        await service.handleTransferDestinationRequest(requestNamingHeather());

        expect(mockPost).toHaveBeenCalledTimes(1);
        expect(mockPost).toHaveBeenCalledWith(`${CONTROL_URL}/control`, {
          type: 'transfer',
          destination: experimental
            ? experimentalDestination(MANAGER_NUMBER, DEFAULT_FALLBACK_MESSAGE)
            : DEFAULT_DESTINATION,
          content: 'Transferring your call now.',
        });
      },
    );
  });
});
