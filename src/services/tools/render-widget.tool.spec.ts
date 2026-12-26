import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('html2pdf.js', () => ({}));
jest.mock('../widget-validator.service', () => ({
  WIDGET_SANDBOX_PATH: '/assets/widget-sandbox.html',
  validateWidgetInSandbox: jest.fn(),
}));

import { DEFAULT_WIDGET_HEIGHT } from '../../utils/conversation-widgets';
import { validateWidgetInSandbox } from '../widget-validator.service';
import { CLOUD_LOCAL_RESTRICTED_TOOLS, getOllamaToolsSchema } from './index';
import { MAX_WIDGET_CODE_CHARS, MAX_WIDGET_LOAD_RETRIES, renderWidgetTool } from './render-widget.tool';
import { settingsState } from '../settings.service';

const mockValidate = validateWidgetInSandbox as jest.MockedFunction<typeof validateWidgetInSandbox>;

describe('render_widget tool', () => {
  beforeEach(() => {
    mockValidate.mockReset();
    mockValidate.mockResolvedValue({ ok: true });
    settingsState.interactiveWidgetsEnabled = true;
    settingsState.blockLocalToolsOnCloud = false;
  });

  it('omits height from tool schema and documents Settings-modal upward elevation rules', () => {
    expect(renderWidgetTool.parameters.properties).not.toHaveProperty('height');
    expect(renderWidgetTool.description).toContain('--lm-settings-main-bg');
    expect(renderWidgetTool.description).toContain('--lm-settings-card-bg');
    expect(renderWidgetTool.description).toContain('--lm-settings-nested-bg');
    expect(renderWidgetTool.description).toContain('--lm-settings-control-bg');
  });

  it('validates required title, html, and maximum source size', async () => {
    expect(await renderWidgetTool.execute({ title: '  ', html: '<div>ok</div>' })).toEqual({
      error: 'A widget title is required.',
    });
    expect(await renderWidgetTool.execute({ title: 'Demo', html: '   ' })).toEqual({
      error: 'Widget HTML markup is required.',
    });

    const tooLarge = await renderWidgetTool.execute({
      title: 'Huge',
      html: 'x'.repeat(MAX_WIDGET_CODE_CHARS + 10),
    });
    expect(tooLarge.error).toContain('too large');
    expect(mockValidate).not.toHaveBeenCalled();
  });

  it('returns a WidgetAttachment with normalized state and pre-measured uncapped height on success', async () => {
    mockValidate.mockResolvedValue({ ok: true, measuredHeight: 960 });

    const result = await renderWidgetTool.execute({
      title: 'Corner Comparator',
      subtitle: 'Compare border-radius and superellipse',
      html: '<canvas id="c"></canvas>',
      css: '#c { width: 100%; }',
      js: 'window.lm.saveState({ radius: 42 });',
      initial_state: '{"radius": 42, "k": 1.21}',
    });

    expect(mockValidate).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('rendered');
    expect(result.widgetId).toBeTruthy();
    expect(result.attachment).toMatchObject({
      type: 'widget',
      id: result.widgetId,
      title: 'Corner Comparator',
      subtitle: 'Compare border-radius and superellipse',
      html: '<canvas id="c"></canvas>',
      css: '#c { width: 100%; }',
      js: 'window.lm.saveState({ radius: 42 });',
      height: 960,
      initialState: { radius: 42, k: 1.21 },
      state: { radius: 42, k: 1.21 },
    });
    expect(result.attachment.loadError).toBeUndefined();
  });

  it('falls back to DEFAULT_WIDGET_HEIGHT when validation does not report measuredHeight', async () => {
    mockValidate.mockResolvedValue({ ok: true });

    const result = await renderWidgetTool.execute({
      title: 'Simple Demo',
      html: '<div>ok</div>',
    });

    expect(result.status).toBe('rendered');
    expect(result.attachment.height).toBe(DEFAULT_WIDGET_HEIGHT);
  });

  it('triggers silent load-time retry errors before attaching on retry exhaustion', async () => {
    mockValidate.mockResolvedValue({ ok: false, error: 'ReferenceError: foo is not defined (line 1)' });

    const attempt1 = await renderWidgetTool.execute(
      { title: 'Broken Sim', html: '<div id="x"></div>', js: 'foo();' },
      { widgetLoadFailureCount: 0 },
    );
    expect(attempt1.widgetLoadFailed).toBe(true);
    expect(attempt1.attachment).toBeUndefined();
    expect(attempt1.error).toContain('attempt 1 of 3');

    const attempt2 = await renderWidgetTool.execute(
      { title: 'Broken Sim', html: '<div id="x"></div>', js: 'foo();' },
      { widgetLoadFailureCount: 1 },
    );
    expect(attempt2.widgetLoadFailed).toBe(true);
    expect(attempt2.attachment).toBeUndefined();
    expect(attempt2.error).toContain('attempt 2 of 3');

    const attempt3 = await renderWidgetTool.execute(
      { title: 'Broken Sim', html: '<div id="x"></div>', js: 'foo();' },
      { widgetLoadFailureCount: MAX_WIDGET_LOAD_RETRIES },
    );
    expect(attempt3.status).toBe('rendered_with_error');
    expect(attempt3.attachment).toBeDefined();
    expect(attempt3.attachment.type).toBe('widget');
    expect(attempt3.attachment.loadError).toContain('ReferenceError: foo is not defined');
  });

  it('respects interactiveWidgetsEnabled setting and remains allowed on Ollama Cloud', () => {
    expect(CLOUD_LOCAL_RESTRICTED_TOOLS.has('render_widget')).toBe(false);

    settingsState.interactiveWidgetsEnabled = true;
    settingsState.blockLocalToolsOnCloud = true;
    const cloudEnabled = getOllamaToolsSchema({ isCloudModel: true });
    expect(cloudEnabled.some(tool => tool.function.name === 'render_widget')).toBe(true);

    settingsState.interactiveWidgetsEnabled = false;
    const disabledSchema = getOllamaToolsSchema({ isCloudModel: false });
    expect(disabledSchema.some(tool => tool.function.name === 'render_widget')).toBe(false);
  });
});
