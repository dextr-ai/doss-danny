import { mewsClient } from '../client/MewsClient';
import { MewsCredentials } from '../types';
import { mewsTokenService } from './tokenService';

export interface MewsCustomerDetails {
  firstName: string;
  lastName: string;
  email?: string;
  /** Already formatted for Mews (E.164). */
  phone?: string;
}

/**
 * The Mews customer id for these details: the first customer Mews finds by
 * email or phone, otherwise a new one.
 */
export async function findOrCreateMewsCustomer(
  credentials: MewsCredentials,
  customer: MewsCustomerDetails,
): Promise<string> {
  // Customer search/create require ChainId under a portfolio token.
  const chainCredentials = {
    ...credentials,
    chainId: await mewsTokenService.resolveChainId(credentials),
  };

  const searchFilters: { emails?: string[]; phoneNumbers?: string[] } = {};
  if (customer.email) searchFilters.emails = [customer.email];
  if (customer.phone) searchFilters.phoneNumbers = [customer.phone];

  const existingCustomers =
    searchFilters.emails || searchFilters.phoneNumbers
      ? await mewsClient.searchCustomers(searchFilters, chainCredentials)
      : [];
  if (existingCustomers.length > 0) return existingCustomers[0].Id;

  const created = await mewsClient.createCustomer(
    {
      FirstName: customer.firstName,
      LastName: customer.lastName,
      ...(customer.email && { Email: customer.email }),
      ...(customer.phone && { Phone: customer.phone }),
    },
    chainCredentials,
  );
  return created.Id;
}
