import { describe, expect, it, jest } from '@jest/globals';
import { readMapToolStream } from './utility';

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    ok: true,
    status: 200,
    text: async () => '',
    body: {
      getReader: () => ({
        read: async () => {
          if (index < chunks.length) {
            return { done: false, value: encoder.encode(chunks[index++]) };
          }
          return { done: true, value: undefined };
        },
      }),
    },
  } as unknown as Response;
}

describe('readMapToolStream', () => {
  it('returns map_widget payload as a map attachment without dispatching mapWidgetEvent', async () => {
    const mapEventSpy = jest.fn();
    window.addEventListener('mapWidgetEvent', mapEventSpy);

    const mapData = {
      center: [2.3522, 48.8566],
      userLocation: null,
      places: [
        {
          id: 'place-1',
          name: 'Louvre',
          category: 'museum',
          address: 'Rue de Rivoli, Paris',
          opening_hours: '09:00-18:00',
          lat: 48.8606,
          lon: 2.3376,
        },
      ],
    };
    const response = makeSseResponse([
      `event: map_widget\ndata: ${JSON.stringify(mapData)}\n\n`,
      `event: tool_result\ndata: ${JSON.stringify({ result: { count: 1, places: [{ name: 'Louvre' }] } })}\n\n`,
    ]);

    try {
      const result = (await readMapToolStream(response, 'msg-1')) as Record<string, any>;
      expect(mapEventSpy).not.toHaveBeenCalled();
      expect(result.count).toBe(1);
      expect(result.message).toContain('above your reply');
      expect(result.attachment).toEqual({
        type: 'map',
        mapData,
      });
    } finally {
      window.removeEventListener('mapWidgetEvent', mapEventSpy);
    }
  });
});
