import { afterEach, describe, expect, it, jest } from '@jest/globals';

let mockId = 0;
jest.mock('nanoid', () => ({ nanoid: () => `map-test-${++mockId}` }));
jest.mock('html2pdf.js', () => ({}));

import { renderMapTool } from './render-map.tool';
import { toolService } from '../tool.service';
import state, { storeService } from '../../store/store';

describe('render_map tool', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders a curated map attachment with normalized coordinates, title, subtitle, note, and deduplication', async () => {
    const result = await renderMapTool.execute({
      title: 'Lisbon Specialty Coffee & Viewpoints',
      subtitle: 'Alfama & Baixa highlights',
      places: [
        {
          name: 'Lady White Coffee',
          lat: 38.7116397,
          lon: -9.128487,
          category: 'cafe',
          address: 'Rua de São Miguel, Lisboa',
          note: 'Great flat white in Alfama',
        },
        // Duplicate at same coords should be deduplicated
        {
          name: 'lady white coffee',
          latitude: 38.7116397,
          longitude: -9.128487,
          category: 'cafe',
        },
        // Aliased lat/lng keys
        {
          name: 'Miradouro de Santa Luzia',
          latitude: 38.7117382,
          lng: -9.1301295,
          category: 'viewpoint',
          address: 'Largo de Santa Luzia, Lisboa',
        },
      ],
    });

    expect(result.status).toBe('rendered');
    expect(result.placeCount).toBe(2);
    expect(result.message).toContain('above your reply');
    expect(result.attachment?.type).toBe('map');
    expect(result.attachment?.mapData.title).toBe('Lisbon Specialty Coffee & Viewpoints');
    expect(result.attachment?.mapData.subtitle).toBe('Alfama & Baixa highlights');
    expect(result.attachment?.mapData.userLocation).toBeNull();
    expect(result.attachment?.mapData.places).toHaveLength(2);
    expect(result.attachment?.mapData.places[0]).toMatchObject({
      name: 'Lady White Coffee',
      category: 'cafe',
      note: 'Great flat white in Alfama',
    });
    expect(result.attachment?.mapData.center[0]).toBeCloseTo((-9.128487 + -9.1301295) / 2, 5);
    expect(result.attachment?.mapData.center[1]).toBeCloseTo((38.7116397 + 38.7117382) / 2, 5);
  });

  it('accepts JSON-stringified places and user_location payloads', async () => {
    const result = await renderMapTool.execute({
      title: 'Nearby Spot',
      places: '[{"name":"Central Cafe","lat":47.5,"lon":19.0,"category":"cafe"}]',
      user_location: '{"latitude":47.49,"longitude":19.01}',
    });

    expect(result.status).toBe('rendered');
    expect(result.attachment?.mapData.places).toHaveLength(1);
    expect(result.attachment?.mapData.userLocation).toEqual({ lat: 47.49, lon: 19.01 });
  });

  it('returns clear errors on missing, empty, or invalid places', async () => {
    const nonArray = await renderMapTool.execute({ places: 'not an array' });
    expect(nonArray.error).toMatch(/JSON array/i);

    const empty = await renderMapTool.execute({ places: [] });
    expect(empty.error).toMatch(/at least 1 valid location/i);

    const badCoords = await renderMapTool.execute({
      places: [{ name: 'Nowhere', lat: 999, lon: 0 }],
    });
    expect(badCoords.error).toMatch(/No valid places/i);
  });

  it('omits large map attachment from persisted tool log while returning attachment', async () => {
    state.activeConversationId = 'conv-map';
    state.activeMessages = [];
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);

    const attachments = await toolService.executeToolCalls(
      [
        {
          function: {
            name: 'render_map',
            arguments: {
              title: 'Lisbon Map',
              places: [{ name: 'Miradouro de Santa Luzia', lat: 38.7117, lon: -9.1301, category: 'viewpoint' }],
            },
          },
        },
      ],
      'conv-map',
      'wf-map',
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].type).toBe('map');

    const toolMsg = state.activeMessages.find(m => m.role === 'tool' && m.name === 'render_map');
    expect(toolMsg).toBeDefined();
    const parsed = JSON.parse(toolMsg!.content);
    expect(parsed.status).toBe('rendered');
    expect(parsed.attachment).toBeUndefined();
  });
});
