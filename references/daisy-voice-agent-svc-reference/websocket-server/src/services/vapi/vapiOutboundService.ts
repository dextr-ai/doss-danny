import axios, { AxiosError } from 'axios';
import config from '../../config';
import { isSamePhone } from '../../lockbox/matching/callerMatch';
import logger from '../../utils/logger';
import { VapiOutboundCallBody } from '../../validators/vapiOutboundCallSchema';

/** Strip invisible Unicode (e.g. U+200C) that breaks E.164 when copy-pasted from UIs */
function sanitizePhoneNumber(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

/** VAPI's error text can quote the number it dialled; keep only its last 4 digits. */
function maskPhoneNumbers(text: string): string {
  return text.replace(/\+?\d[\d\s().-]{5,}(\d{4})/g, '…$1');
}

/** The most phone numbers `GET /phone-number` returns at once. */
const PHONE_NUMBER_LIST_LIMIT = 1000;

export interface VapiRequestOptions {
  /** Overrides `API_TIMEOUT` for this request. */
  timeoutMs?: number;
}

export class VapiOutboundService {
  /**
   * Creates an outbound phone call via Vapi (POST /call).
   * @see https://docs.vapi.ai/calls/outbound-calling
   */
  async createOutboundCall(
    body: VapiOutboundCallBody,
    options: VapiRequestOptions = {},
  ): Promise<unknown> {
    const apiKey = this.apiKey();

    const payload: Record<string, unknown> = {
      phoneNumberId: body.phone_number_id,
      customer: { number: sanitizePhoneNumber(body.customer_number) },
    };

    if (body.assistant_id) {
      payload.assistantId = body.assistant_id;
    }
    if (body.assistant) {
      payload.assistant = body.assistant;
    }
    if (body.schedule_plan) {
      payload.schedulePlan = body.schedule_plan;
    }

    const overrides: Record<string, unknown> = {
      ...(body.assistant_overrides ?? {}),
    };
    if (body.message !== undefined && body.message !== '') {
      overrides.firstMessage = body.message;
    }
    if (Object.keys(overrides).length > 0) {
      payload.assistantOverrides = overrides;
    }

    try {
      const { data } = await axios.post(`${this.baseUrl()}/call`, payload, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: options.timeoutMs ?? config.API_TIMEOUT,
      });
      return data;
    } catch (err) {
      if (axios.isAxiosError(err)) {
        const ax = err as AxiosError<{ message?: string }>;
        const status = ax.response?.status ?? 502;
        const msg =
          (ax.response?.data as { message?: string })?.message ||
          ax.message ||
          'Vapi outbound call failed';
        logger.error('VapiOutboundService.createOutboundCall failed', {
          status,
          message: maskPhoneNumbers(String(msg)),
        });
        const e = new Error(msg) as Error & {
          statusCode: number;
          details?: unknown;
        };
        e.statusCode = status;
        e.details = ax.response?.data;
        throw e;
      }
      throw err;
    }
  }

  /**
   * The id of the VAPI Phone Number resource for `phoneNumber` (numbers
   * compare on their last 10 digits), for `phone_number_id` on an outbound
   * call. Null when VAPI has no such number; throws when VAPI can't be read.
   * Only the id is kept: the list also carries each number's Twilio
   * credentials.
   */
  async findPhoneNumberId(
    phoneNumber: string,
    options: VapiRequestOptions = {},
  ): Promise<string | null> {
    const apiKey = this.apiKey();
    const { data } = await axios.get(`${this.baseUrl()}/phone-number`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      params: { limit: PHONE_NUMBER_LIST_LIMIT },
      timeout: options.timeoutMs ?? config.API_TIMEOUT,
    });
    const numbers = Array.isArray(data)
      ? (data as Array<{ id?: unknown; number?: unknown }>)
      : [];
    const match = numbers.find(
      (entry) =>
        typeof entry?.number === 'string' &&
        isSamePhone(entry.number, phoneNumber),
    );
    return typeof match?.id === 'string' ? match.id : null;
  }

  private apiKey(): string {
    const apiKey = config.VAPI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('VAPI_API_KEY is not configured');
    }
    return apiKey;
  }

  private baseUrl(): string {
    return (config.VAPI_API_BASE_URL || 'https://api.vapi.ai').replace(
      /\/$/,
      '',
    );
  }
}

export const vapiOutboundService = new VapiOutboundService();
