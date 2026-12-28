import type { MapCoordinates, MapPlace, MapWidgetData } from '../../utils/utility';
import type { ToolDefinition } from './tool.interface';

const MAX_MAP_PLACES = 50;

function parseJsonIfString(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return raw;
  try {
    return JSON.parse(trimmed);
  } catch {
    return raw;
  }
}

function asArray(raw: unknown): unknown[] | undefined {
  const parsed = parseJsonIfString(raw);
  return Array.isArray(parsed) ? parsed : undefined;
}

function asRecord(raw: unknown): Record<string, unknown> | undefined {
  const parsed = parseJsonIfString(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return undefined;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isValidLatLon(lat: number, lon: number): boolean {
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

function parseCoordinatesObject(raw: unknown): MapCoordinates | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const lat = toFiniteNumber(obj.lat ?? obj.latitude);
  const lon = toFiniteNumber(obj.lon ?? obj.lng ?? obj.longitude);
  if (lat === null || lon === null || !isValidLatLon(lat, lon)) return null;
  return { lat, lon };
}

function parseCenter(raw: unknown): [number, number] | null {
  const arr = asArray(raw);
  if (arr && arr.length === 2) {
    const lon = toFiniteNumber(arr[0]);
    const lat = toFiniteNumber(arr[1]);
    if (lat !== null && lon !== null && isValidLatLon(lat, lon)) {
      return [lon, lat];
    }
  }
  const obj = parseCoordinatesObject(raw);
  if (obj) {
    return [obj.lon, obj.lat];
  }
  return null;
}

export interface RenderMapArgs {
  title?: string;
  subtitle?: string;
  places: Array<{
    id?: string | number;
    name?: string;
    lat?: number;
    latitude?: number;
    lon?: number;
    lng?: number;
    longitude?: number;
    category?: string;
    address?: string;
    opening_hours?: string;
    note?: string;
  }>;
  user_location?: { lat?: number; latitude?: number; lon?: number; lng?: number; longitude?: number };
  center?: [number, number] | { lat?: number; lon?: number };
}

export const renderMapTool: ToolDefinition = {
  name: 'render_map',
  description:
    'Render a single curated interactive map card inline in the chat with numbered pins and clickable place cards. ' +
    'Use this AFTER gathering locations via search_place_by_query or search_nearby_places (or with known verified coordinates) so you can filter out irrelevant/duplicate results and combine related places onto one clean map instead of showing raw search dumps. ' +
    'Do not call render_map if the user only asked for factual information like an address or distance and does not need a visual map.',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Short, clear map title displayed in the card header (e.g., "Lisbon Specialty Coffee & Viewpoints").',
      },
      subtitle: {
        type: 'string',
        description: 'Optional one-line subtitle providing context (e.g., neighborhood or day of itinerary).',
      },
      places: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Place display name.' },
            lat: { type: 'number', description: 'Latitude in decimal degrees (-90 to 90).' },
            lon: { type: 'number', description: 'Longitude in decimal degrees (-180 to 180).' },
            category: { type: 'string', description: 'Optional short category label (e.g., "cafe", "restaurant", "viewpoint").' },
            address: { type: 'string', description: 'Optional street address or neighborhood.' },
            opening_hours: { type: 'string', description: 'Optional opening hours summary.' },
            note: { type: 'string', description: 'Optional short curated tip or description for this pin.' },
          },
          required: ['name', 'lat', 'lon'],
        },
        description: 'Curated list of 1 to 50 places to display on the map: [{ name, lat, lon, category?, address?, opening_hours?, note? }].',
      },
      user_location: {
        type: 'object',
        properties: {
          lat: { type: 'number', description: 'Reference/user latitude (-90 to 90).' },
          lon: { type: 'number', description: 'Reference/user longitude (-180 to 180).' },
        },
        required: ['lat', 'lon'],
        description: 'Optional user or origin coordinates to show a blue location marker and distance badges.',
      },
      center: {
        type: 'array',
        items: { type: 'number' },
        description: 'Optional initial map center as [longitude, latitude]. Auto-computed from places when omitted.',
      },
    },
    required: ['places'],
  },
  execute: async (rawArgs: RenderMapArgs) => {
    const args = (asRecord(rawArgs) ?? rawArgs ?? {}) as RenderMapArgs & Record<string, unknown>;
    const rawPlaces = asArray(args?.places);
    if (!rawPlaces) {
      return {
        error: 'places must be a JSON array of location objects: [{ name, lat, lon, category?, address?, note? }].',
      };
    }
    if (rawPlaces.length === 0) {
      return {
        error: 'places must contain at least 1 valid location with name, lat, and lon.',
      };
    }

    const normalizedPlaces: MapPlace[] = [];
    const seenKeys = new Set<string>();

    for (let index = 0; index < rawPlaces.length && normalizedPlaces.length < MAX_MAP_PLACES; index++) {
      const item = asRecord(rawPlaces[index]);
      if (!item) continue;
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
      const lat = toFiniteNumber(item.lat ?? item.latitude);
      const lon = toFiniteNumber(item.lon ?? item.lng ?? item.longitude);
      if (!name || lat === null || lon === null || !isValidLatLon(lat, lon)) {
        continue;
      }

      const dedupeKey = `${name.toLowerCase()}|${lat.toFixed(5)}|${lon.toFixed(5)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const rawId = item.id;
      const id =
        typeof rawId === 'number' || (typeof rawId === 'string' && rawId.trim())
          ? rawId
          : `pin-${normalizedPlaces.length + 1}`;
      const category = typeof item.category === 'string' ? item.category.trim() : '';
      const address = typeof item.address === 'string' ? item.address.trim() : '';
      const openingHours =
        typeof item.opening_hours === 'string'
          ? item.opening_hours.trim()
          : typeof item.openingHours === 'string'
            ? item.openingHours.trim()
            : '';
      const note = typeof item.note === 'string' && item.note.trim() ? item.note.trim() : undefined;

      normalizedPlaces.push({
        id,
        name,
        lat,
        lon,
        category,
        address,
        opening_hours: openingHours,
        ...(note ? { note } : {}),
      });
    }

    if (normalizedPlaces.length === 0) {
      return {
        error: 'No valid places were provided. Each place requires a non-empty name and valid numeric lat (-90..90) and lon (-180..180).',
      };
    }

    const title = typeof args?.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
    const subtitle = typeof args?.subtitle === 'string' && args.subtitle.trim() ? args.subtitle.trim() : undefined;
    const userLocation = parseCoordinatesObject(args?.user_location ?? args?.userLocation);

    const avgLat = normalizedPlaces.reduce((sum, p) => sum + p.lat, 0) / normalizedPlaces.length;
    const avgLon = normalizedPlaces.reduce((sum, p) => sum + p.lon, 0) / normalizedPlaces.length;
    const center: [number, number] = parseCenter(args?.center) ?? [avgLon, avgLat];

    const mapData: MapWidgetData = {
      ...(title ? { title } : {}),
      ...(subtitle ? { subtitle } : {}),
      center,
      userLocation,
      places: normalizedPlaces,
    };

    const placeNoun = normalizedPlaces.length === 1 ? 'location' : 'locations';
    return {
      status: 'rendered',
      ...(title ? { title } : {}),
      placeCount: normalizedPlaces.length,
      places: normalizedPlaces.map(p => ({
        name: p.name,
        ...(p.category ? { category: p.category } : {}),
        lat: p.lat,
        lon: p.lon,
      })),
      message: `Rendered interactive map${title ? ` "${title}"` : ''} with ${normalizedPlaces.length} ${placeNoun}. The interactive map card will be displayed above your reply in the chat UI.`,
      attachment: {
        type: 'map' as const,
        mapData,
      },
    };
  },
};
