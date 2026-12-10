/* global describe, expect, it, jest */
import {
  guestNameFromStructuredOutputs,
  VapiWebhookService,
} from '../vapi.webhook.service';

const TOKEN = 'test-token';

function makeService() {
  const answerAssistantRequest = jest.fn().mockResolvedValue({
    assistantId: 'assistant-1',
    assistantOverrides: {
      variableValues: { guest_memory: 'x', guest_first_name: 'Laurie' },
    },
  });
  const service = new VapiWebhookService({
    assistantServerToken: TOKEN,
    conversationService: {} as never,
    sessionService: {} as never,
    roomReservationService: {} as never,
    escalationService: {} as never,
    hotelService: {} as never,
    notificationFactory: {} as never,
    smsService: {} as never,
    discountService: {} as never,
    hotelConfigurationService: {} as never,
    followupPaymentLinkService: {} as never,
    guestMemoryService: {
      answerAssistantRequest,
      recordConversation: jest.fn(),
    },
  });
  return { service, answerAssistantRequest };
}

describe('VapiWebhookService.handleAssistantRequest', () => {
  const payload = {
    message: {
      type: 'assistant-request',
      phoneNumber: { number: '+18285550100' },
      customer: { number: '+15555550142' },
    },
  };

  it('answers with the assistant and the guest memory', async () => {
    const { service, answerAssistantRequest } = makeService();
    const response = await service.handleAssistantRequest(payload, TOKEN);
    expect(answerAssistantRequest).toHaveBeenCalledWith(payload.message);
    expect(response.assistantId).toBe('assistant-1');
  });

  it('refuses a request without the server token', async () => {
    const { service, answerAssistantRequest } = makeService();
    await expect(
      service.handleAssistantRequest(payload, 'wrong'),
    ).rejects.toThrow('Webhook Error: invalid signature');
    expect(answerAssistantRequest).not.toHaveBeenCalled();
  });
});

describe('guestNameFromStructuredOutputs', () => {
  it('reads an object result', () => {
    expect(
      guestNameFromStructuredOutputs({
        a: {
          name: 'Guest Name',
          result: { first_name: 'Laurie', last_name: 'Logan' },
        },
      }),
    ).toEqual({ firstName: 'Laurie', lastName: 'Logan' });
  });

  it('reads a plain string result', () => {
    expect(
      guestNameFromStructuredOutputs({
        a: { name: 'Guest Name', result: 'Laurie Ann Logan' },
      }),
    ).toEqual({ firstName: 'Laurie', lastName: 'Ann Logan' });
  });

  it('is empty when there is no name output', () => {
    expect(guestNameFromStructuredOutputs(undefined)).toEqual({
      firstName: null,
      lastName: null,
    });
    expect(
      guestNameFromStructuredOutputs({
        a: { name: 'Caller Intent', result: {} },
      }),
    ).toEqual({ firstName: null, lastName: null });
  });
});

describe('guestNameFromStructuredOutputs, plain-string edge cases', () => {
  it('drops placeholders and titles', () => {
    expect(
      guestNameFromStructuredOutputs({
        a: { name: 'Guest Name', result: 'Not provided' },
      }),
    ).toEqual({ firstName: null, lastName: null });
    expect(
      guestNameFromStructuredOutputs({
        a: { name: 'Guest Name', result: 'Mr. John Smith' },
      }),
    ).toEqual({ firstName: 'John', lastName: 'Smith' });
  });
});
