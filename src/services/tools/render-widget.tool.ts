import type { WidgetAttachment } from '../../types/interfaces';
import {
  clampWidgetHeight,
  createWidgetId,
  DEFAULT_WIDGET_HEIGHT,
  MAX_WIDGET_HEIGHT,
  MIN_WIDGET_HEIGHT,
  sanitizeWidgetState,
} from '../../utils/conversation-widgets';
import { validateWidgetInSandbox } from '../widget-validator.service';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

export const MAX_WIDGET_CODE_CHARS = 250_000;
export const MAX_WIDGET_LOAD_RETRIES = 2;

export interface RenderWidgetArgs {
  title: string;
  subtitle?: string;
  html: string;
  css?: string;
  js?: string;
  height?: number;
  initial_state?: Record<string, unknown> | string;
}

function parseInitialState(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      return sanitizeWidgetState(JSON.parse(trimmed));
    } catch {
      return undefined;
    }
  }
  return sanitizeWidgetState(raw);
}

export const renderWidgetTool: ToolDefinition = {
  name: 'render_widget',
  description:
    'Render a custom, self-contained interactive HTML/CSS/JS component inline in the chat inside a locked-down offline sandbox. ' +
    'Use this ONLY when live interaction or dynamic custom visualization genuinely clarifies the answer (e.g., interactive calculators, parameter comparators, STEM/physics/math simulations, geometry/easing/CSS explorers, custom UI playgrounds, or interactive charts backed by real or computed data). ' +
    'Keep this strictly separate from other specialized tools: NEVER use render_widget for Mermaid flowcharts/sequence/architecture/ER/state diagrams (use render_diagram), geographic maps (use search_place_by_query or search_nearby_places), raster artwork or image edits (use generate_image or upscale_image), downloadable PDF reports (use generate_pdf_report), general Python/JS computation or file analysis (use execute_code), plain prose/static tables, or charts with fabricated mock numbers. ' +
    'Sandbox rules: pure offline Web Platform only (HTML5, CSS, Canvas 2D, SVG, WebGL); never load external CDNs, stylesheets, fonts, fetch/XHR, or rely on navigator.clipboard. ' +
    'Style cleanly using LocalMind theme tokens (--lm-bg-canvas, --lm-bg-surface, --lm-settings-card-bg, --lm-settings-recessed-bg, --lm-border-default, --lm-text-primary, --lm-text-secondary, --lm-text-muted, --lm-accent-primary, --lm-accent-text, --lm-accent-soft-bg). ' +
    'Use window.lm.initialState to initialize controls, call window.lm.saveState(stateObj) whenever controls change so user tweaks persist across reloads and follow-up turns, and use window.lm.theme / window.lm.onThemeChange(theme => ...) to redraw Canvas/WebGL on Light/Dark switches.',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Short human-readable title shown in the widget header.',
      },
      subtitle: {
        type: 'string',
        description: 'Optional concise one-line description shown under the title.',
      },
      html: {
        type: 'string',
        description:
          'HTML body markup for the widget (no outer <!doctype>/<html> boilerplate needed, though inline <style>/<script> tags are supported as fallback).',
      },
      css: {
        type: 'string',
        description: 'Optional CSS styles for the widget. Prefer --lm-* theme variables so both Light and Dark themes look native.',
      },
      js: {
        type: 'string',
        description:
          'Optional interactive JavaScript executed after HTML mounts. Use standard Web Platform APIs and window.lm ({ initialState, saveState, theme, onThemeChange }).',
      },
      height: {
        type: 'number',
        description: `Optional initial height hint in pixels (${MIN_WIDGET_HEIGHT}-${MAX_WIDGET_HEIGHT}, default ${DEFAULT_WIDGET_HEIGHT}). The widget also auto-fits content height within this range.`,
        minimum: MIN_WIDGET_HEIGHT,
        maximum: MAX_WIDGET_HEIGHT,
        default: DEFAULT_WIDGET_HEIGHT,
      },
      initial_state: {
        type: 'object',
        description:
          'Optional JSON-serializable default state object exposed as window.lm.initialState and restored when the user clicks Reset.',
      },
    },
    required: ['title', 'html'],
  },
  execute: async (args: RenderWidgetArgs, context?: ToolExecutionContext) => {
    const title = typeof args?.title === 'string' ? args.title.trim() : '';
    const subtitle = typeof args?.subtitle === 'string' && args.subtitle.trim() ? args.subtitle.trim() : undefined;
    const html = typeof args?.html === 'string' ? args.html.trim() : '';
    const css = typeof args?.css === 'string' && args.css.trim() ? args.css : undefined;
    const js = typeof args?.js === 'string' && args.js.trim() ? args.js : undefined;

    if (!title) return { error: 'A widget title is required.' };
    if (!html) return { error: 'Widget HTML markup is required.' };

    const totalSize = html.length + (css?.length ?? 0) + (js?.length ?? 0);
    if (totalSize > MAX_WIDGET_CODE_CHARS) {
      return {
        error: `Widget source is too large (${totalSize} chars; limit is ${MAX_WIDGET_CODE_CHARS}). Simplify the markup or script and try again.`,
      };
    }

    const height = clampWidgetHeight(args?.height, DEFAULT_WIDGET_HEIGHT);
    const initialState = parseInitialState(args?.initial_state);

    context?.onProgress?.({ stage: 'validating', title });

    const validation = await validateWidgetInSandbox({
      html,
      css,
      js,
      initialState,
      signal: context?.signal,
    });

    const widgetId = createWidgetId('widget');

    if (!validation.ok) {
      const priorFailures = Math.max(0, context?.widgetLoadFailureCount ?? 0);
      const errorText = validation.error || 'Unknown widget load error';
      if (priorFailures < MAX_WIDGET_LOAD_RETRIES) {
        return {
          error: `Widget failed load-time validation (attempt ${priorFailures + 1} of ${MAX_WIDGET_LOAD_RETRIES + 1}): ${errorText}. Fix the HTML/CSS/JS error and call render_widget again.`,
          widgetLoadFailed: true,
        };
      }

      const erroredAttachment: WidgetAttachment = {
        type: 'widget',
        id: widgetId,
        title,
        ...(subtitle ? { subtitle } : {}),
        html,
        ...(css ? { css } : {}),
        ...(js ? { js } : {}),
        height,
        ...(initialState ? { initialState, state: sanitizeWidgetState(initialState) } : {}),
        loadError: errorText,
      };

      return {
        status: 'rendered_with_error',
        widgetId,
        title,
        error: errorText,
        message: `Rendered widget "${title}" with a runtime error after reaching the load-time retry limit (${MAX_WIDGET_LOAD_RETRIES + 1} attempts).`,
        attachment: erroredAttachment,
      };
    }

    const attachment: WidgetAttachment = {
      type: 'widget',
      id: widgetId,
      title,
      ...(subtitle ? { subtitle } : {}),
      html,
      ...(css ? { css } : {}),
      ...(js ? { js } : {}),
      height,
      ...(initialState ? { initialState, state: sanitizeWidgetState(initialState) } : {}),
    };

    return {
      status: 'rendered',
      widgetId,
      title,
      message: `Rendered interactive widget: ${title}`,
      attachment,
    };
  },
};
