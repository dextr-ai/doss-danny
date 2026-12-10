import { generateResNexusPartnerNotes } from '../helper';

describe('generateResNexusPartnerNotes', () => {
  it('adds the length-of-stay discount line when a discount was applied', () => {
    const notes = generateResNexusPartnerNotes({
      currency: 'USD',
      baseRate: 170,
      taxes: 17,
      amountPaid: 187,
      lengthOfStayDiscountInclTax: 33,
    });

    expect(notes).toContain('Already Paid = $187.00');
    expect(notes).toContain(
      'Dextr length-of-stay discount applied = $33.00 (incl. tax)',
    );
  });

  it('leaves the discount line out when no discount was applied', () => {
    const notes = generateResNexusPartnerNotes({
      currency: 'USD',
      baseRate: 200,
      taxes: 20,
      amountPaid: 220,
      lengthOfStayDiscountInclTax: 0,
    });

    expect(notes).not.toContain('length-of-stay discount');
  });
});
