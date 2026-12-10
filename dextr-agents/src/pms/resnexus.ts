// ResNexus Availability Exchange client (OTA connection type).
// Reference: references/resnexus_api_call/RESNEXUS_API_REFERENCE.md, next to this repo.

const BASE_URL = 'https://www.availabilityexchange.com/gateway';

export type ResNexusCreds = { username: string; password: string };

export function credsFromEnv(env = process.env): ResNexusCreds {
  const { RESNEXUS_USERNAME: username, RESNEXUS_PASSWORD: password } = env;
  if (!username || !password) throw new Error('RESNEXUS_USERNAME and RESNEXUS_PASSWORD must be set');
  return { username, password };
}

// Keys can contain special characters; ResNexus needs them URL-encoded before base64.
const authHeader = (c: ResNexusCreds) =>
  'Basic ' + Buffer.from(`${encodeURIComponent(c.username)}:${encodeURIComponent(c.password)}`).toString('base64');

export class ResNexusError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}
/** ResNexus definitely refused (a 4xx, or errors in the reply): nothing happened. A 5xx or no answer may have. */
export const isRejection = (e: unknown) => e instanceof ResNexusError && (e.status === undefined || e.status < 500);

async function call<T>(creds: ResNexusCreds, endpoint: string, init: { query?: Record<string, unknown>; body?: unknown }): Promise<T> {
  const qs = new URLSearchParams(
    Object.entries(init.query ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]),
  ).toString();
  const res = await fetch(`${BASE_URL}/${endpoint}${qs ? `?${qs}` : ''}`, {
    method: init.body ? 'POST' : 'GET',
    headers: { Authorization: authHeader(creds), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ResNexusError(`${endpoint} HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
  const json = JSON.parse(text) as T & { response_errors?: string[] };
  // HTTP 200 can still carry errors.
  if (json.response_errors?.length) throw new ResNexusError(`${endpoint}: ${json.response_errors.join('; ').slice(0, 300)}`);
  return json;
}

// ---- response shapes (only the fields we use) ----

export type UnitGroup = {
  unit_group_id: number;
  name: string;
  description: string;
  number_of_units: number;
  per_unit_capacity: number;
  max_children: number;
  unit_type: string;
};

export type AvailableGroup = {
  unit_group_id: number;
  unit_group_name: string;
  number_of_units_available: number;
  rate: number; // stay total before tax
  taxes: number;
  fees: number;
  amountCharged: number; // PMS deposit
  rate_for_date_list: { ResDate: string; Rate: number }[];
};

export type Quote = {
  available: 'Y' | 'N';
  base_rate: number;
  taxes: number;
  fees: number;
  amountCharged: number;
  rate_for_date_list: { ResDate: string; Rate: number }[];
};

export type CalendarBlock = { start_date: string; end_date: string; price: number; available_units: number; min_stay: number };

export type Customer = {
  first_name: string;
  last_name: string;
  phone_number: string;
  email?: string;
  address?: { address_line?: string; city?: string; state_or_province?: string; postal_code?: string; country?: string };
};

// ---- endpoints ----

export const getBusiness = (c: ResNexusCreds, businessId: string) =>
  call<{ businesses: Record<string, unknown>[] }>(c, 'getbusinesses', { query: { business_id: businessId } }).then((r) => r.businesses[0]);

export const getPolicies = (c: ResNexusCreds, businessId: string) =>
  call<{ policies: Record<string, string | null> }>(c, 'getpolicies', { query: { business_id: businessId } }).then((r) => r.policies);

export const getUnitGroups = (c: ResNexusCreds, businessId: string) =>
  call<{ unit_groups: UnitGroup[] }>(c, 'getunitgroups', { query: { business_id: businessId } }).then((r) => r.unit_groups);

/** Every room type free for the whole stay, with prices. lastNight is inclusive (check-out minus one day). */
export const getAllAvailability = (c: ResNexusCreds, businessId: string, arrival: string, lastNight: string, adults: number, children: number) =>
  call<{ groups?: AvailableGroup[] }>(c, 'getAllAvailability', {
    query: { business_id: businessId, start_date: arrival, end_date: lastNight, num_adults: adults, num_children: children },
  }).then((r) => r.groups ?? []);

export const getCalendar = (c: ResNexusCreds, businessId: string, from: string, to: string) =>
  call<{ calendars: { unit_group_id: number; data: CalendarBlock[] }[] }>(c, 'getcalendar', {
    query: { business_id: businessId, start_date: from, end_date: to },
  }).then((r) => r.calendars ?? []);

export const getQuote = (c: ResNexusCreds, businessId: string, unitGroupId: string, checkIn: string, checkOut: string, adults: number, children: number) =>
  call<Quote>(c, 'getquote', {
    query: { business_id: businessId, unit_group_id: unitGroupId, check_in: checkIn, check_out: checkOut, num_adults: adults, num_children: children },
  });

export type AddReservationInput = {
  business_id: string;
  unit_group_id: string;
  check_in: string;
  check_out: string;
  num_adults: number;
  num_children: number;
  customer: Customer;
  external_id: string; // ours, <= 25 chars; required to modify or cancel later
  notes_from_partner?: string;
};

// ResNexus rejects the body unless IDs are numbers, counts are strings and an address object is present (matches Daisy).
// The body add/modify expect: numeric ids, string counts, upper-case external id, a full address object.
const reservationBody = (input: AddReservationInput) => ({
  ...input,
  business_id: Number(input.business_id),
  unit_group_id: Number(input.unit_group_id),
  num_adults: String(input.num_adults),
  num_children: String(input.num_children),
  external_id: input.external_id.toUpperCase(),
  customer: { email: '', ...input.customer, address: { address_line: '', city: '', postal_code: '', state_or_province: '', country: '', ...input.customer.address } },
});

export const addReservation = (c: ResNexusCreds, input: AddReservationInput) =>
  call<{ reservation_id: string | number; quote?: Quote }>(c, 'addreservation', { body: reservationBody(input) });

export const cancelReservation = (c: ResNexusCreds, businessId: string, externalId: string) =>
  call<{ reservation_id: string | number }>(c, 'cancelreservation', { body: { business_id: Number(businessId), external_id: externalId.toUpperCase() } });

// ---- the rest of the Availability Exchange API (used by the ResNexus MCP server) ----

/** Any read endpoint by name, with its query parameters (for endpoints Danny doesn't need typed). */
export const aeGet = <T = unknown>(c: ResNexusCreds, endpoint: string, query: Record<string, unknown>) => call<T>(c, endpoint, { query });

export const getUnits = (c: ResNexusCreds, businessId: string, unitIds?: string) => aeGet(c, 'getunits', { business_id: businessId, unit_id: unitIds });
export const getNightlyAvailability = (c: ResNexusCreds, q: { businessId: string; from: string; lastNight: string; unitId?: string; unitGroupId?: string }) =>
  aeGet(c, 'getavailability', { business_id: q.businessId, start_date: q.from, end_date: q.lastNight, unit_id: q.unitId, unit_group_id: q.unitGroupId });
export const getRates = (c: ResNexusCreds, q: { businessId: string; from: string; to: string; adults: number; children?: number; unitId?: string; unitGroupId?: string }) =>
  aeGet(c, 'getrates', { business_id: q.businessId, start_date: q.from, end_date: q.to, num_adults: q.adults, num_children: q.children, unit_id: q.unitId, unit_group_id: q.unitGroupId });
export const getLowestRate = (c: ResNexusCreds, q: { businessId: string; checkIn: string; checkOut: string; adults: number; children?: number }) =>
  aeGet(c, 'getlowestrate', { business_id: q.businessId, check_in: q.checkIn, check_out: q.checkOut, num_adults: q.adults, num_children: q.children });
export const getBookingLink = (c: ResNexusCreds, businessId: string) => aeGet<{ booking_url: string }>(c, 'getbookinglink', { business_id: businessId });

/** Changes a reservation Dextr created (matched by external_id). Takes the full stay, like add, plus the new quote. */
export const modifyReservation = (c: ResNexusCreds, input: AddReservationInput, quote: Quote) =>
  call<{ reservation_id: string | number; quote?: Quote }>(c, 'modifyreservation', { body: { ...reservationBody(input), quote } });
