import { WELCOME_MESSAGES } from '../constants/constants';
import { isHolidaySeason } from './holiday-season';

/**
 * Returns the day-of-month (1-31) for the nth occurrence of a weekday (0=Sun..6=Sat) in the given month (0-11).
 */
function getNthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): number {
  const firstDayWeekday = new Date(year, month, 1).getDay();
  const offset = (weekday - firstDayWeekday + 7) % 7;
  return 1 + offset + (n - 1) * 7;
}

/**
 * Returns the day-of-month (1-31) for the last occurrence of a weekday (0=Sun..6=Sat) in the given month (0-11).
 */
function getLastWeekdayOfMonth(year: number, month: number, weekday: number): number {
  const lastDate = new Date(year, month + 1, 0);
  const lastDay = lastDate.getDate();
  const lastWeekday = lastDate.getDay();
  const offset = (lastWeekday - weekday + 7) % 7;
  return lastDay - offset;
}

/**
 * Computes Western (Gregorian) Easter Sunday for a given year using the Anonymous Gregorian algorithm.
 */
export function getEasterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1; // 0-indexed
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function getDayOfYear(date: Date): number {
  const startUtc = Date.UTC(date.getFullYear(), 0, 0);
  const currentUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((currentUtc - startUtc) / 86_400_000);
}

function isSameMonthDay(a: Date, month: number, day: number): boolean {
  return a.getMonth() === month && a.getDate() === day;
}

const FIXED_DATE_MESSAGES: Readonly<Record<string, ReadonlyArray<string>>> = {
  '0-1': ['Happy New Year!', 'Cheers to a fresh start!', 'New year, new ideas!', 'Welcome to a brand new year!'],
  '0-2': ['Happy New Year!', 'Cheers to a fresh start!', 'Hope the new year is off to a great start!'],
  '0-6': ["Happy Three Kings' Day!", 'Wishing you a bright Epiphany!'],
  '1-2': ['Happy Groundhog Day!', 'Six more weeks of ideas?'],
  '1-14': ["Happy Valentine's Day!", 'Spread a little kindness today.', "Made with care. What's on your mind?"],
  '1-29': ['Happy Leap Day!', 'Enjoy your bonus day!', 'An extra day to create!'],
  '2-8': ["Happy International Women's Day!", 'Celebrating women everywhere today.'],
  '2-14': ['Happy Pi Day! 3.14159...', 'Slice into something curious today.'],
  '2-17': ["Happy St. Patrick's Day!", 'Feeling lucky today?'],
  '3-1': ["Happy April Fools' Day!", 'Promise, no tricks today.'],
  '3-22': ['Happy Earth Day!', "Here's to our pale blue dot."],
  '3-23': ['Happy World Book Day!', 'What are we reading today?'],
  '4-1': ['Happy May Day!', 'Cheers to everyone who builds.'],
  '4-4': ['May the 4th be with you!', 'Ready for a galaxy of ideas?'],
  '4-20': ['Happy World Bee Day!', 'Bee curious today!'],
  '5-5': ['Happy World Environment Day!', 'Small steps make a big difference.'],
  '5-8': ['Happy World Oceans Day!', 'Ready to dive into something new?'],
  '5-19': ['Happy Juneteenth!', 'Celebrating freedom today.'],
  '6-4': ['Happy 4th of July!', 'Wishing you a sparkling 4th!'],
  '6-20': ['Happy Moon Landing Day!', 'Shoot for the moon today.'],
  '7-19': ['Happy World Photography Day!', 'Capture something great today.'],
  '8-27': ['Happy World Tourism Day!', 'Where are we exploring today?'],
  '9-1': ['Happy Coffee Day! Grab a mug.', 'Powered by curiosity and coffee.'],
  '9-4': ['Happy World Animal Day!'],
  '9-5': ["Happy World Teachers' Day!", 'Thank a teacher today.'],
  '9-10': ['Be kind to your mind today.', 'Take a breath. How can I help?'],
  '9-24': ['Happy United Nations Day!'],
  '9-31': ['Happy Halloween!', 'Any spooky ideas tonight?', 'No tricks, just helpful treats.'],
  '10-1': ['Honoring loved ones today.', 'Wishing you a peaceful day.'],
  '10-11': ['Honoring those who served.', 'Remembering with gratitude today.'],
  '10-19': ["Happy International Men's Day!"],
  '11-1': ['Hello, December!', 'Happy holidays!', 'Let the cozy season begin.'],
  '11-6': ['Happy St. Nicholas Day!', 'Wishing you a cozy St. Nicholas Day.'],
  '11-24': ['Merry Christmas Eve!', 'Cozy Christmas Eve to you!', 'Warmest wishes tonight!'],
  '11-25': ['Merry Christmas!', 'Wishing you a joyful Christmas!', 'Warmest Christmas wishes!', 'Happy holidays!'],
  '11-26': ['Happy Boxing Day!', "Hope you're enjoying the holidays!"],
  '11-31': ["Happy New Year's Eve!", 'Cheers to the year behind us!', 'Ready to ring in the new year?'],
};

const ASTRONOMICAL_SEASON_MESSAGES: Readonly<Record<string, ReadonlyArray<string>>> = {
  '2-20': ['Happy first day of spring!', 'Fresh season, fresh ideas.'],
  '5-21': ['Happy first day of summer!', 'Longest day, plenty of time to create.'],
  '8-22': ['Happy first day of autumn!', 'Cozy season begins.'],
  '11-21': ['Happy first day of winter!', 'Shortest day, coziest nights.'],
};

const HOLIDAY_SEASON_MESSAGES: ReadonlyArray<string> = [
  'Happy holidays!',
  'Warmest wishes this season!',
  'Cozy up. What can I help with?',
  'Wishing you a bright holiday season.',
];

const SPOOKY_SEASON_MESSAGES: ReadonlyArray<string> = [
  'Spooky season is here!',
  'What are we conjuring up today?',
];

/**
 * Returns the pool of welcome messages appropriate for the given local date.
 * Exact holidays take priority over multi-day seasonal windows, falling back to WELCOME_MESSAGES.
 */
export function getWelcomeMessagesForDate(date: Date = new Date()): ReadonlyArray<string> {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();

  // 1. Exact fixed-date holidays and observances
  const fixedMessages = FIXED_DATE_MESSAGES[`${month}-${day}`];
  if (fixedMessages) {
    return fixedMessages;
  }

  // 2. Movable holidays
  const easter = getEasterSunday(year);
  if (isSameMonthDay(date, easter.month, easter.day)) {
    return ['Happy Easter!', 'Wishing you a joyful Easter!', 'Hope your Easter is bright.'];
  }
  const easterMonday = new Date(year, easter.month, easter.day + 1);
  if (isSameMonthDay(date, easterMonday.getMonth(), easterMonday.getDate())) {
    return ['Happy Easter Monday!', 'Hope you had a wonderful Easter.'];
  }

  // MLK Day (3rd Monday of January)
  if (month === 0 && day === getNthWeekdayOfMonth(year, 0, 1, 3)) {
    return ["Honoring Dr. King's legacy today.", 'Remembering MLK Day.'];
  }

  // Mother's Day (2nd Sunday of May)
  if (month === 4 && day === getNthWeekdayOfMonth(year, 4, 0, 2)) {
    return ["Happy Mother's Day!", 'Celebrating moms everywhere today.'];
  }

  // Memorial Day (last Monday of May)
  if (month === 4 && day === getLastWeekdayOfMonth(year, 4, 1)) {
    return ['Remembering and honoring today.'];
  }

  // Father's Day (3rd Sunday of June)
  if (month === 5 && day === getNthWeekdayOfMonth(year, 5, 0, 3)) {
    return ["Happy Father's Day!", 'Celebrating dads everywhere today.'];
  }

  // Labor Day (1st Monday of September)
  if (month === 8 && day === getNthWeekdayOfMonth(year, 8, 1, 1)) {
    return ['Happy Labor Day!', "Hope you're enjoying a restful day."];
  }

  // Programmer's Day (256th day of the year)
  if (getDayOfYear(date) === 256) {
    return ["Happy Programmer's Day!", "Here's to bug-free code today."];
  }

  // Thanksgiving (4th Thursday of November) & Black Friday (next day)
  const thanksgivingDay = getNthWeekdayOfMonth(year, 10, 4, 4);
  if (month === 10 && day === thanksgivingDay) {
    return ['Happy Thanksgiving!', "Grateful you're here today.", 'Hope your table is full of joy.'];
  }
  if (month === 10 && day === thanksgivingDay + 1) {
    return ['Happy Black Friday!', 'Hunting for great ideas today?'];
  }

  // Playful Friday the 13th
  if (date.getDay() === 5 && day === 13) {
    return ['Happy Friday the 13th!', 'No bad luck here. Ask away.'];
  }

  // 3. Astronomical season starts (lower priority than holidays like Father's Day on Jun 21, 2026)
  const seasonStartMessages = ASTRONOMICAL_SEASON_MESSAGES[`${month}-${day}`];
  if (seasonStartMessages) {
    return seasonStartMessages;
  }

  // 4. Multi-day seasonal windows
  if (isHolidaySeason(date)) {
    return HOLIDAY_SEASON_MESSAGES;
  }

  if (month === 9 && day >= 25 && day <= 30) {
    return SPOOKY_SEASON_MESSAGES;
  }

  // 4. Default everyday greetings
  return WELCOME_MESSAGES;
}

export function pickWelcomeMessage(date: Date = new Date(), random: () => number = Math.random): string {
  const pool = getWelcomeMessagesForDate(date);
  if (pool.length === 0) {
    return WELCOME_MESSAGES[0];
  }
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
  return pool[index];
}
