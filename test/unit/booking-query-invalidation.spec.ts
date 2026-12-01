import { QueryClient } from '@tanstack/react-query';

const liveBookingKeys = {
  all: ['live-booking'] as const,
  mine: (status: string) => [...liveBookingKeys.all, 'mine', { status }] as const,
};

const makeupBookingKeys = {
  all: ['makeup-booking'] as const,
  mine: (status: string) => [...makeupBookingKeys.all, 'mine', { status }] as const,
};

describe('booking query keys', () => {
  it('scopes my bookings by status while preserving invalidation roots', () => {
    const client = new QueryClient();
    client.setQueryData(liveBookingKeys.mine('confirmed'), ['live']);
    client.setQueryData(makeupBookingKeys.mine('all'), ['makeup']);

    expect(client.getQueryData(liveBookingKeys.mine('confirmed'))).toEqual(['live']);
    expect(liveBookingKeys.mine('confirmed')[0]).toBe(liveBookingKeys.all[0]);
    expect(makeupBookingKeys.mine('all')[0]).toBe(makeupBookingKeys.all[0]);
  });

  it('does not overlap live and makeup invalidation roots', () => {
    expect(liveBookingKeys.all[0]).not.toBe(makeupBookingKeys.all[0]);
  });
});