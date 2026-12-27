import { ToolDefinition } from './tool.interface';

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: string;
  resolvedTimeZone: string;
  offsetMinutes: number;
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatUtcOffset = (offsetMinutes: number): string => {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const hours = Math.floor(absMinutes / 60);
  const minutes = absMinutes % 60;
  return `${sign}${pad2(hours)}:${pad2(minutes)}`;
};

const normalizeTimeZoneInput = (timezone: unknown): string => {
  if (typeof timezone !== 'string') return '';
  const trimmed = timezone.trim();
  if (!trimmed) return '';
  if (trimmed.toUpperCase() === 'Z') return 'UTC';
  return trimmed;
};

const getZonedDateParts = (date: Date, timeZone: string): ZonedDateParts => {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find(part => part.type === type)?.value ?? '';

  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = Number(get('hour'));
  const minute = Number(get('minute'));
  const second = Number(get('second'));
  const dayOfWeek = get('weekday');
  const resolvedTimeZone = formatter.resolvedOptions().timeZone;

  const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const actualUtcSecMs = Math.floor(date.getTime() / 1000) * 1000;
  const offsetMinutes = Math.round((wallAsUtcMs - actualUtcSecMs) / 60000);

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dayOfWeek,
    resolvedTimeZone,
    offsetMinutes,
  };
};

const isDaylightSavingTime = (date: Date, timeZone: string, currentOffsetMinutes: number): boolean => {
  const year = date.getUTCFullYear();
  const janOffset = getZonedDateParts(new Date(Date.UTC(year, 0, 1, 12, 0, 0)), timeZone).offsetMinutes;
  const julOffset = getZonedDateParts(new Date(Date.UTC(year, 6, 1, 12, 0, 0)), timeZone).offsetMinutes;
  if (janOffset === julOffset) {
    return false;
  }
  const standardOffset = Math.min(janOffset, julOffset);
  return currentOffsetMinutes > standardOffset;
};

export const getWorldTimeForDate = (timezone: string, now: Date = new Date()) => {
  const normalized = normalizeTimeZoneInput(timezone);
  if (!normalized) {
    return {
      error: 'A valid IANA timezone is required (e.g., "UTC", "Europe/Bucharest", "America/New_York").',
    };
  }

  try {
    const zoned = getZonedDateParts(now, normalized);
    const dateStr = `${zoned.year}-${pad2(zoned.month)}-${pad2(zoned.day)}`;
    const timeStr = `${pad2(zoned.hour)}:${pad2(zoned.minute)}:${pad2(zoned.second)}`;
    const utcOffset = formatUtcOffset(zoned.offsetMinutes);
    const isDst = isDaylightSavingTime(now, zoned.resolvedTimeZone, zoned.offsetMinutes);

    const canonicalTimeZone =
      normalized.toLowerCase() === zoned.resolvedTimeZone.toLowerCase() ? zoned.resolvedTimeZone : normalized;

    return {
      timezone: canonicalTimeZone,
      datetime: `${dateStr}T${timeStr}${utcOffset}`,
      utc_offset: utcOffset,
      day_of_week: zoned.dayOfWeek,
      date: dateStr,
      time: timeStr,
      is_dst: isDst,
    };
  } catch {
    return {
      error: `Invalid timezone "${normalized}". Ensure the parameter matches an official IANA Time Zone database name (e.g., "UTC", "Europe/Bucharest", "America/New_York").`,
    };
  }
};

export const getWorldTimeTool: ToolDefinition = {
  name: 'get_world_time',
  description: 'Get the exact current local time, date, and timezone configuration details for a specific timezone region.',
  parameters: {
    type: 'object',
    properties: {
      timezone: {
        type: 'string',
        description: 'The IANA timezone identifier (e.g., "UTC", "Europe/Bucharest", "America/New_York", "Asia/Tokyo").',
      },
    },
    required: ['timezone'],
  },
  execute: async (args: { timezone: string }) => {
    return getWorldTimeForDate(args?.timezone);
  },
};
