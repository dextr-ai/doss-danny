/**
 * A `getReservation` answer as it may be logged: the reservation's id,
 * status, dates and room assignment, without the guests' names, emails,
 * phones or addresses.
 */
export function summarizeReservationBody(body: unknown): unknown {
  if (!body || typeof body !== 'object') return '[reservation not logged]';
  const { success, message, data } = body as Record<string, unknown>;
  if (!data || typeof data !== 'object') return { success, message };
  const reservation = data as Record<string, unknown>;
  const rooms = (value: unknown) =>
    Array.isArray(value)
      ? value.map((room) => {
          const r = (room ?? {}) as Record<string, unknown>;
          return {
            subReservationID: r.subReservationID,
            roomTypeID: r.roomTypeID,
            roomID: r.roomID,
            startDate: r.startDate,
            endDate: r.endDate,
          };
        })
      : undefined;
  return {
    success,
    message,
    data: {
      reservationID: reservation.reservationID,
      status: reservation.status,
      startDate: reservation.startDate,
      endDate: reservation.endDate,
      assigned: rooms(reservation.assigned),
      unassigned: rooms(reservation.unassigned),
    },
  };
}
