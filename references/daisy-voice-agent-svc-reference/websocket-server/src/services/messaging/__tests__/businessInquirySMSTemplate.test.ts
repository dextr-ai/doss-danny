/* global describe, expect, it */
import {
  BUSINESS_INQUIRY_SMS_MAX_LENGTH,
  businessInquiryEscalationMessage,
  businessInquirySMSTemplate,
} from '@/services/messaging/messageTemplates';

const DETAILS = {
  callerName: 'Pat Vendor',
  company: 'Blue Ridge Linens',
  callbackNumber: '+18285550123',
  reason: 'wants to offer a linen service for all five hotels',
};

describe('businessInquirySMSTemplate', () => {
  it('names the hotel, then the caller, company, callback number and reason on one line', () => {
    expect(businessInquirySMSTemplate('The 1850 Hotel', DETAILS)).toBe(
      'Business inquiry (The 1850 Hotel): Pat Vendor, Blue Ridge Linens, +18285550123, wants to offer a linen service for all five hotels',
    );
  });

  it('leaves out the parts the caller did not give', () => {
    expect(
      businessInquirySMSTemplate('The Haven Hotel', {
        callerName: 'Pat Vendor',
        reason: 'magazine advertising',
      }),
    ).toBe(
      'Business inquiry (The Haven Hotel): Pat Vendor, magazine advertising',
    );
  });

  it('puts line breaks and repeated spaces on one line', () => {
    expect(
      businessInquirySMSTemplate('The Windmoor', {
        ...DETAILS,
        company: '  Blue   Ridge\nLinens ',
        reason: 'linen service\n\nfor  the suites',
      }),
    ).toBe(
      'Business inquiry (The Windmoor): Pat Vendor, Blue Ridge Linens, +18285550123, linen service for the suites',
    );
  });

  it(`cuts a long inquiry to at most ${BUSINESS_INQUIRY_SMS_MAX_LENGTH} characters ending in plain dots`, () => {
    const text = businessInquirySMSTemplate('The Getaway', {
      ...DETAILS,
      reason: 'sponsorship of the summer concert series '.repeat(20),
    });

    expect(text.length).toBeLessThanOrEqual(BUSINESS_INQUIRY_SMS_MAX_LENGTH);
    expect(text.length).toBeGreaterThan(BUSINESS_INQUIRY_SMS_MAX_LENGTH - 5);
    expect(text.startsWith('Business inquiry (The Getaway): Pat Vendor')).toBe(
      true,
    );
    expect(text.endsWith('...')).toBe(true);
    expect(text).not.toContain('…');
  });

  it(`keeps a text of exactly ${BUSINESS_INQUIRY_SMS_MAX_LENGTH} characters whole`, () => {
    const prefix = 'Business inquiry (H): Pat, ';
    const reason = 'x'.repeat(BUSINESS_INQUIRY_SMS_MAX_LENGTH - prefix.length);

    const text = businessInquirySMSTemplate('H', { callerName: 'Pat', reason });

    expect(text).toBe(prefix + reason);
  });
});

describe('businessInquiryEscalationMessage', () => {
  it('starts with BUSINESS INQUIRY and the reason, then the company and callback number', () => {
    expect(businessInquiryEscalationMessage(DETAILS)).toBe(
      'BUSINESS INQUIRY: wants to offer a linen service for all five hotels\nCompany: Blue Ridge Linens\nCallback: +18285550123',
    );
  });

  it('leaves out the company and callback number when not given', () => {
    expect(
      businessInquiryEscalationMessage({
        callerName: 'Pat Vendor',
        reason: 'magazine advertising',
      }),
    ).toBe('BUSINESS INQUIRY: magazine advertising');
  });
});
