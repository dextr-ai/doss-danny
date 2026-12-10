import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelBooking, modifyBooking } from '../src/dextr-pms/reservations.js';
import * as pms from '../src/dextr-pms/store.js';
import { HotelSchema, type HotelBundle } from '../src/hotelkit/schema.js';
import { RulesSchema } from '../src/hotelkit/configs/index.js';
import { freshDb } from './helpers.js';

const calls: { endpoint: string; query: URLSearchParams; body?: Record<string, unknown> }[] = [];
function fakeResNexus(available = 'Y') {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const endpoint = u.pathname.split('/').pop()!;
    calls.push({ endpoint, query: u.searchParams, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = endpoint === 'getquote' ? { available, base_rate: 300, taxes: 40, fees: 20 } : { reservation_id: 555, response_errors: [] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) } as unknown as Response;
  }));
}
afterEach(() => vi.unstubAllGlobals());

const bundle = { hotel: HotelSchema.parse({ slug: 'h', name: 'H', timezone: 'America/Denver', rooms: { '11550': 'King' }, pms: { provider: 'resnexus', business_id: '1', write_enabled: true } }), rules: RulesSchema.parse({}) } as unknown as HotelBundle;
const creds = { username: 'u', password: 'p' };

async function booked() {
  const db = await freshDb();
  await db.execute(pms.bookingStatement({ hotel: 'h', externalId: 'DX1', confirmation: '555', guestName: 'Ana Ruiz', phone: '+13855550100', details: { room_type_id: '11549', arrival: '2027-01-10', departure: '2027-01-12', adults: 2, children: 0, first_name: 'Ana', last_name: 'Ruiz', phone: '+13855550100' }, total: 400 }));
  return { db, booking: (await pms.ledgerBooking(db, 'h', 'dx1'))! };
}

describe('changing and cancelling a booking', () => {
  it('modifies with a fresh quote and updates the ledger', async () => {
    fakeResNexus();
    const { db, booking } = await booked();
    const r = await modifyBooking(creds, db, bundle, booking, { arrival: '2027-01-11', departure: '2027-01-14', room_type_id: '11550' });
    expect(r).toMatchObject({ ok: true, confirmation: '555', room_total: 360 });
    const sent = calls.find((c) => c.endpoint === 'modifyreservation')!.body!;
    expect(sent).toMatchObject({ external_id: 'DX1', unit_group_id: 11550, check_in: '2027-01-11', check_out: '2027-01-14', num_adults: '2', quote: { base_rate: 300 } });
    expect(await pms.ledgerBooking(db, 'h', 'DX1')).toMatchObject({ status: 'modified', arrival: '2027-01-11', room: 'King', total: 360 });
  });

  it('refuses when the new stay isn’t available, without touching ResNexus or the ledger', async () => {
    fakeResNexus('N');
    const { db, booking } = await booked();
    expect(await modifyBooking(creds, db, bundle, booking, { arrival: '2027-01-20', departure: '2027-01-22' })).toMatchObject({ ok: false, code: 'unavailable' });
    expect(calls.some((c) => c.endpoint === 'modifyreservation')).toBe(false);
    expect((await pms.ledgerBooking(db, 'h', 'DX1'))?.status).toBe('booked');
  });

  it('cancels once, in ResNexus and the ledger', async () => {
    fakeResNexus();
    const { db, booking } = await booked();
    expect(await cancelBooking(creds, db, bundle, booking)).toEqual({ ok: true });
    expect(calls.find((c) => c.endpoint === 'cancelreservation')!.body).toMatchObject({ external_id: 'DX1' });
    const again = (await pms.ledgerBooking(db, 'h', 'DX1'))!;
    expect(again.status).toBe('cancelled');
    expect(await cancelBooking(creds, db, bundle, again)).toMatchObject({ ok: false, code: 'cancelled' });
    expect(await modifyBooking(creds, db, bundle, again, { arrival: '2027-02-01' })).toMatchObject({ ok: false, code: 'cancelled' });
  });
});
