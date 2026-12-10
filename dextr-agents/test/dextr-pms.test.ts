import { describe, expect, it } from 'vitest';
import * as pms from '../src/dextr-pms/store.js';
import type { CatalogItem } from '../src/hotelkit/configs/index.js';
import { freshDb } from './helpers.js';

const item = (over: Partial<CatalogItem> = {}): CatalogItem => ({
  id: 'firepit', name: 'Firepit kit', kind: 'add_on', description: '', price: 25, price_unit: 'each', inventory: 3, inventory_per: 'total', max_per_order: 4, how_to_buy: 'request', active: true, ...over,
});

async function withBooking() {
  const db = await freshDb();
  await db.execute({
    sql: `INSERT INTO bookings (hotel, external_id, pms_reservation_id, guest_name, phone, details, phone_key, total_amount) VALUES ('h','DX1','555','Ana Ruiz','+13855550100',?, '13855550100', 400)`,
    args: [JSON.stringify({ arrival: '2027-01-10', departure: '2027-01-12', adults: 2, pets: 1, room_type_id: '11549', first_name: 'Ana', last_name: 'Ruiz', phone: '+13855550100' })],
  });
  await pms.recordCharge(db, { hotel: 'h', externalId: 'DX1', confirmation: '555', type: 'pet_fee', amount: 100 });
  return db;
}

describe('Dextr PMS orders', () => {
  it('records orders and refuses more than the stock left or the per-order limit', async () => {
    const db = await freshDb();
    expect(await pms.createOrder(db, { hotel: 'h', item: item(), quantity: 2, guestName: 'Ana' })).toMatchObject({ ok: true, total: 50 });
    expect(await pms.remaining(db, 'h', item())).toBe(1);
    expect(await pms.createOrder(db, { hotel: 'h', item: item(), quantity: 2 })).toEqual({ ok: false, reason: 'Only 1 left.' });
    expect(await pms.createOrder(db, { hotel: 'h', item: item({ inventory: null }), quantity: 5 })).toEqual({ ok: false, reason: 'At most 4 per order.' });
    await db.execute(`UPDATE pms_orders SET status = 'cancelled'`);
    expect(await pms.remaining(db, 'h', item())).toBe(3);
    expect(await pms.remaining(db, 'h', item({ inventory: null }))).toBeNull();
  });

  it('never oversells when requests arrive at the same time', async () => {
    const db = await freshDb();
    const results = await Promise.all(Array.from({ length: 6 }, () => pms.createOrder(db, { hotel: 'h', item: item(), quantity: 1 })));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(await pms.remaining(db, 'h', item())).toBe(0);
  });

  it('counts per-night stock by night and needs the night', async () => {
    const db = await freshDb();
    const nightly = item({ inventory: 1, inventory_per: 'night' });
    expect(await pms.createOrder(db, { hotel: 'h', item: nightly, quantity: 1 })).toMatchObject({ ok: false });
    expect(await pms.createOrder(db, { hotel: 'h', item: nightly, quantity: 1, forDate: '2027-01-10' })).toMatchObject({ ok: true });
    expect(await pms.createOrder(db, { hotel: 'h', item: nightly, quantity: 1, forDate: '2027-01-10' })).toEqual({ ok: false, reason: 'Sold out.' });
    expect(await pms.createOrder(db, { hotel: 'h', item: nightly, quantity: 1, forDate: '2027-01-11' })).toMatchObject({ ok: true });
  });
});

describe('Dextr PMS booking lookup', () => {
  it('finds bookings by caller ID, last 4 digits or confirmation, narrowed by last name and arrival', async () => {
    const db = await withBooking();
    expect((await pms.findBookings(db, 'h', { method: 'caller_id', callerPhone: '+1 (385) 555-0100' }))[0]).toMatchObject({ confirmation: '555', status: 'booked', arrival: '2027-01-10', room_type_id: '11549', charges: [{ type: 'pet_fee', amount: 100, status: 'to_collect' }] });
    expect(await pms.findBookings(db, 'h', { method: 'last4', last4: '0100' })).toHaveLength(1);
    expect(await pms.findBookings(db, 'h', { method: 'last4', last4: '0100' }, { lastName: 'ruiz' })).toHaveLength(1);
    expect(await pms.findBookings(db, 'h', { method: 'last4', last4: '0100' }, { lastName: 'Smith' })).toHaveLength(0);
    expect(await pms.findBookings(db, 'h', { method: 'last4', last4: '12' })).toHaveLength(0);
    expect(await pms.findBookings(db, 'h', { method: 'confirmation', confirmation: '555' }, { arrival: '2027-01-11' })).toHaveLength(0);
    expect(await pms.findBookings(db, 'h', { method: 'caller_id', callerPhone: '+13855550199' })).toHaveLength(0);
    expect(await pms.findBookings(db, 'other', { method: 'confirmation', confirmation: '555' })).toHaveLength(0);
    expect(await pms.findBookings(db, 'h', { method: 'caller_id' })).toHaveLength(0);
  });

  it('records the guest’s own number for last-4 lookups, separate from the caller ID', async () => {
    const db = await freshDb();
    await db.execute(pms.bookingStatement({ hotel: 'h', externalId: 'DX2', confirmation: '777', guestName: 'Kim Lee', phone: '+1 801 555 4321', details: { arrival: '2027-02-01', departure: '2027-02-03', room_type_id: '1' }, callerPhone: '+13855550100', total: 200, groupId: 'g1' }));
    expect(await pms.findBookings(db, 'h', { method: 'last4', last4: '4321' })).toHaveLength(1);
    expect((await pms.findBookings(db, 'h', { method: 'caller_id', callerPhone: '+18015554321' }))[0]).toMatchObject({ group_id: 'g1' });
  });

  it('keeps the ledger in step when a booking is cancelled', async () => {
    const db = await withBooking();
    await pms.updateBookingInLedger(db, 'h', 'dx1', { status: 'cancelled' });
    const [b] = await pms.findBookings(db, 'h', { method: 'confirmation', confirmation: '555' });
    expect(b).toMatchObject({ status: 'cancelled', charges: [{ type: 'pet_fee', status: 'waived' }] });
    expect((await pms.ledgerBooking(db, 'h', 'dx1'))?.status).toBe('cancelled');
  });
});
