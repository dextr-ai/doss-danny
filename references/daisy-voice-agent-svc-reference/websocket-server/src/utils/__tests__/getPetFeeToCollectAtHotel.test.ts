import { PaymentProvider } from '../../types/enums';
import { getPetFeeToCollectAtHotel } from '../reservation';

function room(petFee?: number | null, numPets?: number) {
  return {
    num_pets: numPets,
    quote: { platform_pricing: { pet_fee_incl_tax: petFee } },
  } as never;
}

describe('getPetFeeToCollectAtHotel', () => {
  it('sums the pet fee and the pets across rooms for ResNexus', () => {
    expect(
      getPetFeeToCollectAtHotel(PaymentProvider.RESNEXUS, [
        room(22.5, 1),
        room(22.5, 2),
      ]),
    ).toEqual({ amount: 45, numPets: 3 });
  });

  it('counts 0 pets for rooms with no num_pets', () => {
    expect(
      getPetFeeToCollectAtHotel(PaymentProvider.RESNEXUS, [room(22.5)]),
    ).toEqual({ amount: 22.5, numPets: 0 });
  });

  it('returns null for ResNexus when no room has a pet fee', () => {
    expect(
      getPetFeeToCollectAtHotel(PaymentProvider.RESNEXUS, [
        room(null, 1),
        room(0, 1),
        { quote: null } as never,
      ]),
    ).toBeNull();
  });

  it('returns null for a provider that records the pet fee itself', () => {
    expect(
      getPetFeeToCollectAtHotel(PaymentProvider.STRIPE, [room(22.5, 1)]),
    ).toBeNull();
  });

  it('returns null when the hotel has no payment provider', () => {
    expect(getPetFeeToCollectAtHotel(undefined, [room(22.5, 1)])).toBeNull();
  });
});
