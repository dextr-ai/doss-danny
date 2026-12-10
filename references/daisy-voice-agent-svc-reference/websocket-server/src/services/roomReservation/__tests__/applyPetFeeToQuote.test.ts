import { GetQuoteResponse } from '@/resNexus/model/response/quote';
import { PetFeeConfiguration } from '@/types/hotelConfiguration';
import { PetFeeStrategyType } from '@/types/petFeeStrategy';
import { applyPetFeeToQuote } from '../helper';

const CABIN_UNIT_GROUP_ID = 11;
const RV_SITE_UNIT_GROUP_ID = 22;

const petFeeConfig: PetFeeConfiguration = {
  strategy: PetFeeStrategyType.PerNightPerPet,
  fee_amount: 20,
  room_type_overrides: [
    {
      room_type_ids: [String(RV_SITE_UNIT_GROUP_ID)],
      strategy: PetFeeStrategyType.FlatFee,
      fee_amount: 0,
    },
  ],
};

function quoteFor(unitGroupId: number): GetQuoteResponse {
  return {
    check_in: '2099-01-07',
    check_out: '2099-01-09',
    unit_group_id: unitGroupId,
    base_rate: 200,
    taxes: 30,
    fees: 0,
    total_amount: 230,
    amountCharged: 230,
  };
}

describe('applyPetFeeToQuote', () => {
  it('stores the pet fee for a room type that charges one', () => {
    const quote = applyPetFeeToQuote(
      'hotel-id',
      quoteFor(CABIN_UNIT_GROUP_ID),
      1,
      petFeeConfig,
    );

    expect(quote.platform_pricing?.pet_fee_incl_tax).toBe(40);
    expect(quote.fees).toBe(40);
  });

  it('stores a 0 pet fee for a room type whose override charges none', () => {
    const quote = applyPetFeeToQuote(
      'hotel-id',
      quoteFor(RV_SITE_UNIT_GROUP_ID),
      1,
      petFeeConfig,
    );

    expect(quote.platform_pricing?.pet_fee_incl_tax).toBe(0);
    expect(quote.fees).toBe(0);
    expect(quote.total_amount).toBe(230);
  });

  it('leaves the pet fee unset when the guest has no pets', () => {
    const quote = applyPetFeeToQuote(
      'hotel-id',
      quoteFor(CABIN_UNIT_GROUP_ID),
      0,
      petFeeConfig,
    );

    expect(quote.platform_pricing?.pet_fee_incl_tax).toBeUndefined();
  });
});
