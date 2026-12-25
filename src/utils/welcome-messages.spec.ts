import { describe, expect, it } from '@jest/globals';
import { WELCOME_MESSAGES } from '../constants/constants';
import { getEasterSunday, getWelcomeMessagesForDate, pickWelcomeMessage } from './welcome-messages';

describe('welcome-messages', () => {
  it('computes Western Easter Sunday accurately across multiple years', () => {
    expect(getEasterSunday(2025)).toEqual({ month: 3, day: 20 }); // April 20, 2025
    expect(getEasterSunday(2026)).toEqual({ month: 3, day: 5 }); // April 5, 2026
    expect(getEasterSunday(2027)).toEqual({ month: 2, day: 28 }); // March 28, 2027
  });

  it('returns exact-date holiday greetings with higher priority than seasonal windows', () => {
    expect(getWelcomeMessagesForDate(new Date(2026, 11, 25))).toContain('Merry Christmas!');
    expect(getWelcomeMessagesForDate(new Date(2026, 11, 24))).toContain('Merry Christmas Eve!');
    expect(getWelcomeMessagesForDate(new Date(2026, 11, 31))).toContain("Happy New Year's Eve!");
    expect(getWelcomeMessagesForDate(new Date(2027, 0, 1))).toContain('Happy New Year!');
    expect(getWelcomeMessagesForDate(new Date(2026, 1, 14))).toContain("Happy Valentine's Day!");
    expect(getWelcomeMessagesForDate(new Date(2026, 9, 31))).toContain('Happy Halloween!');
    expect(getWelcomeMessagesForDate(new Date(2026, 3, 22))).toContain('Happy Earth Day!');
    expect(getWelcomeMessagesForDate(new Date(2026, 4, 4))).toContain('May the 4th be with you!');
    expect(getWelcomeMessagesForDate(new Date(2026, 6, 4))).toContain('Happy 4th of July!');
    expect(getWelcomeMessagesForDate(new Date(2028, 1, 29))).toContain('Happy Leap Day!');
  });

  it('returns movable holiday greetings accurately', () => {
    expect(getWelcomeMessagesForDate(new Date(2026, 3, 5))).toContain('Happy Easter!');
    expect(getWelcomeMessagesForDate(new Date(2026, 3, 6))).toContain('Happy Easter Monday!');
    expect(getWelcomeMessagesForDate(new Date(2026, 4, 10))).toContain("Happy Mother's Day!"); // 2nd Sun of May 2026
    expect(getWelcomeMessagesForDate(new Date(2026, 5, 21))).toContain("Happy Father's Day!"); // 3rd Sun of June 2026 (beats Summer Solstice)
    expect(getWelcomeMessagesForDate(new Date(2025, 5, 21))).toContain('Happy first day of summer!'); // Solstice when not Father's Day
    expect(getWelcomeMessagesForDate(new Date(2025, 5, 15))).toContain("Happy Father's Day!"); // 3rd Sun of June 2025
    expect(getWelcomeMessagesForDate(new Date(2026, 10, 26))).toContain('Happy Thanksgiving!'); // 4th Thu of Nov 2026
    expect(getWelcomeMessagesForDate(new Date(2026, 10, 27))).toContain('Happy Black Friday!');
    expect(getWelcomeMessagesForDate(new Date(2026, 8, 13))).toContain("Happy Programmer's Day!"); // 256th day of non-leap 2026
    expect(getWelcomeMessagesForDate(new Date(2028, 8, 12))).toContain("Happy Programmer's Day!"); // 256th day of leap 2028
  });

  it('returns seasonal greetings during multi-day holiday and spooky windows', () => {
    expect(getWelcomeMessagesForDate(new Date(2026, 11, 15))).toContain('Happy holidays!');
    expect(getWelcomeMessagesForDate(new Date(2027, 0, 4))).toContain('Happy holidays!');
    expect(getWelcomeMessagesForDate(new Date(2026, 9, 28))).toContain('Spooky season is here!');
  });

  it('falls back to default WELCOME_MESSAGES on ordinary days', () => {
    expect(getWelcomeMessagesForDate(new Date(2026, 7, 10))).toBe(WELCOME_MESSAGES);
    expect(pickWelcomeMessage(new Date(2026, 7, 10), () => 0)).toBe(WELCOME_MESSAGES[0]);
  });

  it('picks a deterministic message from the event pool', () => {
    expect(pickWelcomeMessage(new Date(2026, 11, 25), () => 0)).toBe('Merry Christmas!');
  });
});
