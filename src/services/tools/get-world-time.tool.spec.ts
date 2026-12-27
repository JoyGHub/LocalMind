import { describe, expect, it, jest } from '@jest/globals';
import { getWorldTimeForDate, getWorldTimeTool } from './get-world-time.tool';

describe('get_world_time tool', () => {
  it('resolves UTC and UTC aliases locally without making network requests', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const fixedDate = new Date('2026-12-27T21:31:05.987Z');

    const utcResult = getWorldTimeForDate('UTC', fixedDate);
    expect(utcResult).toEqual({
      timezone: 'UTC',
      datetime: '2026-12-27T21:31:05+00:00',
      utc_offset: '+00:00',
      day_of_week: 'Sunday',
      date: '2026-12-27',
      time: '21:31:05',
      is_dst: false,
    });

    const lowercaseResult = getWorldTimeForDate('  utc  ', fixedDate);
    expect(lowercaseResult).toEqual(utcResult);

    const zResult = getWorldTimeForDate('Z', fixedDate);
    expect(zResult).toEqual(utcResult);

    const executeResult = await getWorldTimeTool.execute({ timezone: 'UTC' });
    expect(executeResult.error).toBeUndefined();
    expect(executeResult.timezone).toBe('UTC');
    expect(executeResult.utc_offset).toBe('+00:00');
    expect(executeResult.is_dst).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it('computes accurate local times, offsets, and DST across hemispheres and half-hour zones', () => {
    const winterDate = new Date('2026-01-15T12:00:00.000Z');
    const summerDate = new Date('2026-07-15T12:00:00.000Z');

    // Northern Hemisphere: Europe/Bucharest (EET +02:00 in Jan, EEST +03:00 in Jul)
    expect(getWorldTimeForDate('Europe/Bucharest', winterDate)).toEqual({
      timezone: 'Europe/Bucharest',
      datetime: '2026-01-15T14:00:00+02:00',
      utc_offset: '+02:00',
      day_of_week: 'Thursday',
      date: '2026-01-15',
      time: '14:00:00',
      is_dst: false,
    });
    expect(getWorldTimeForDate('Europe/Bucharest', summerDate)).toEqual({
      timezone: 'Europe/Bucharest',
      datetime: '2026-07-15T15:00:00+03:00',
      utc_offset: '+03:00',
      day_of_week: 'Wednesday',
      date: '2026-07-15',
      time: '15:00:00',
      is_dst: true,
    });

    // Southern Hemisphere: Australia/Sydney (AEDT +11:00 in Jan, AEST +10:00 in Jul)
    expect(getWorldTimeForDate('Australia/Sydney', winterDate)).toMatchObject({
      timezone: 'Australia/Sydney',
      utc_offset: '+11:00',
      is_dst: true,
    });
    expect(getWorldTimeForDate('Australia/Sydney', summerDate)).toMatchObject({
      timezone: 'Australia/Sydney',
      utc_offset: '+10:00',
      is_dst: false,
    });

    // Non-DST fractional offset: Asia/Kolkata (+05:30)
    expect(getWorldTimeForDate('Asia/Kolkata', winterDate)).toMatchObject({
      timezone: 'Asia/Kolkata',
      datetime: '2026-01-15T17:30:00+05:30',
      utc_offset: '+05:30',
      is_dst: false,
    });

    // Midnight formatting uses 00:00:00, never 24:00:00
    expect(getWorldTimeForDate('UTC', new Date('2026-12-27T00:00:00.000Z'))).toMatchObject({
      date: '2026-12-27',
      time: '00:00:00',
    });
  });

  it('returns a clear error for empty or invalid timezones', async () => {
    const emptyRes = await getWorldTimeTool.execute({ timezone: '   ' });
    expect(emptyRes.error).toContain('valid IANA timezone');

    const invalidRes = await getWorldTimeTool.execute({ timezone: 'Mars/Olympus_Mons' });
    expect(invalidRes.error).toContain('Invalid timezone "Mars/Olympus_Mons"');
  });
});
