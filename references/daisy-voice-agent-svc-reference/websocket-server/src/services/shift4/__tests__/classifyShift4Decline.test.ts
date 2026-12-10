import { AVS_DECLINED, CARD_DECLINED } from '@/errors/PaymentDeclinedError';
import {
  classifyShift4Decline,
  describeShift4Decline,
} from '@/services/shift4/classifyShift4Decline';

const sale = (transaction: Record<string, unknown>) => ({ transaction }) as any;

describe('classifyShift4Decline', () => {
  it('treats host reason 77 (AVS value N not accepted) as AVS', () => {
    expect(
      classifyShift4Decline(
        sale({
          responseCode: 'D',
          hostResponse: {
            reasonCode: '77',
            reasonDescription: 'AVS value N not accepted.',
          },
          avs: { result: 'N' },
        }),
      ),
    ).toBe(AVS_DECLINED);
  });

  it('treats any host reason mentioning AVS as AVS', () => {
    expect(
      classifyShift4Decline(
        sale({
          responseCode: 'D',
          hostResponse: { reasonCode: '99', reasonDescription: 'avs mismatch' },
        }),
      ),
    ).toBe(AVS_DECLINED);
  });

  it("treats responseCode 'f' as AVS unless AVS itself passed", () => {
    expect(
      classifyShift4Decline(sale({ responseCode: 'f', avs: { valid: 'N' } })),
    ).toBe(AVS_DECLINED);
    expect(classifyShift4Decline(sale({ responseCode: 'f' }))).toBe(
      AVS_DECLINED,
    );
    expect(
      classifyShift4Decline(sale({ responseCode: 'f', avs: { valid: 'Y' } })),
    ).toBe(CARD_DECLINED);
  });

  it('treats the sandbox AVS shape (no hostResponse) as AVS', () => {
    // Shift4 sandbox, invoice 9845377842 (19 Nov 2026)
    expect(
      classifyShift4Decline(
        sale({
          responseCode: 'D',
          authorizationCode: 'AVS(N)',
          avs: {
            result: 'N',
            streetVerified: 'N',
            postalCodeVerified: 'N',
            valid: 'N',
          },
        }),
      ),
    ).toBe(AVS_DECLINED);
    // Shift4 sandbox, invoice 3960478911: no authorizationCode at all
    expect(
      classifyShift4Decline(
        sale({ responseCode: 'D', avs: { result: 'N', valid: 'N' } }),
      ),
    ).toBe(AVS_DECLINED);
  });

  it('prefers a non-AVS host reason over a failed AVS result', () => {
    expect(
      classifyShift4Decline(
        sale({
          responseCode: 'D',
          avs: { result: 'N', valid: 'N' },
          hostResponse: { reasonCode: '05', reasonDescription: 'Do not honor' },
        }),
      ),
    ).toBe(CARD_DECLINED);
  });

  it('treats a decline whose AVS passed as a card decline', () => {
    expect(
      classifyShift4Decline(
        sale({ responseCode: 'D', avs: { result: 'Y', valid: 'Y' } }),
      ),
    ).toBe(CARD_DECLINED);
  });

  it('treats other declines and missing data as a card decline', () => {
    expect(
      classifyShift4Decline(
        sale({
          responseCode: 'D',
          hostResponse: { reasonCode: '05', reasonDescription: 'Do not honor' },
        }),
      ),
    ).toBe(CARD_DECLINED);
    expect(classifyShift4Decline(undefined)).toBe(CARD_DECLINED);
  });
});

describe('describeShift4Decline', () => {
  it('summarises response code, AVS and host reason', () => {
    expect(
      describeShift4Decline(
        sale({
          responseCode: 'D',
          avs: { result: 'N' },
          hostResponse: {
            reasonCode: '77',
            reasonDescription: 'AVS value N not accepted.',
          },
        }),
      ),
    ).toBe('D / AVS N / 77: AVS value N not accepted.');
    expect(describeShift4Decline(undefined)).toBe('?');
  });
});
