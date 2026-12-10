import { normalizeOpaqueCallerId, SessionType } from '../SessionType';

describe('normalizeOpaqueCallerId', () => {
  it('trims EMAIL conversation ids', () => {
    expect(normalizeOpaqueCallerId(SessionType.EMAIL, ' thread-1 ')).toBe(
      'thread-1',
    );
  });

  it('leaves CHAT ids untouched', () => {
    expect(normalizeOpaqueCallerId(SessionType.CHAT, ' chat-1 ')).toBe(
      ' chat-1 ',
    );
  });

  it('passes through a missing id', () => {
    expect(
      normalizeOpaqueCallerId(SessionType.EMAIL, undefined),
    ).toBeUndefined();
  });
});
