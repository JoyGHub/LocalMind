import type { WidgetAttachment } from '../../types/interfaces';
import {
  clampWidgetHeight,
  createWidgetId,
  DEFAULT_WIDGET_HEIGHT,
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
    'Keep this strictly separate from other specialized tools: NEVER use render_widget for Mermaid flowcharts/sequence/architecture/ER/state diagrams (use render_diagram), statistical or business charts (use render_chart), mathematical/calculus/3D function plots (use plot_math), text/code diffs (use render_diff), geographic maps (use search_place_by_query or search_nearby_places), raster artwork or image edits (use generate_image or upscale_image), downloadable PDFs (use generate_pdf), general Python/JS computation or file analysis (use execute_code), plain prose/static tables, or charts with fabricated mock numbers. ' +
    'Sandbox rules: pure offline Web Platform only (HTML5, CSS, Canvas 2D, SVG, WebGL); never load external CDNs, stylesheets, fonts, fetch/XHR, or rely on navigator.clipboard. ' +
    'Elevation & theme rules (follow LocalMind Settings modal styling strictly—darker in the background, lighter as layers rise): ' +
    '1) The outer widget stage is already --lm-settings-main-bg (keep body transparent; never paint a lighter surface over the whole body). ' +
    '2) Top-level sections/cards use background: var(--lm-settings-card-bg) with border: 1px solid var(--lm-settings-card-border) and var(--lm-settings-divider) for internal dividers. ' +
    '3) Every nested surface inside a section card—stat/KPI tiles, preview boxes, and Canvas/SVG plot frames—MUST step lighter to background: var(--lm-settings-nested-bg) with border: 1px solid var(--lm-settings-card-border). NEVER place darker recessed surfaces (--lm-settings-recessed-bg, --lm-bg-recessed, or dark hex colors) inside cards. ' +
    '4) Interactive controls (buttons, inputs, selects, sliders, active segmented pills) sit at --lm-settings-control-bg / hover --lm-settings-control-hover-bg / border --lm-settings-control-border (native controls already inherit LocalMind defaults). ' +
    '5) Use --lm-text-primary, --lm-text-secondary, --lm-text-muted, --lm-accent-primary, --lm-accent-text, --lm-accent-soft-bg, --lm-text-on-accent, and muted semantic chart/series tokens (--lm-status-info, --lm-status-success, --lm-status-warning, --lm-status-danger, --lm-status-orange, --lm-status-teal, --lm-status-rose) instead of bright neon hard-coded hex colors. ' +
    'Layout rules: Do NOT repeat the widget title or subtitle as a top heading inside html (the card header already shows them). Design compact, responsive layouts (width: 100%, CSS Grid/Flexbox, max-width: 100% on canvases/SVGs) so everything is visible at once without vertical bloat. Never use internal vertical scroll containers (overflow-y: auto, max-height, height: 100vh, or min-height: 100vh); inline widgets auto-size to their full natural height with zero scrollbars. ' +
    'State & theme sync: Use window.lm.initialState to initialize controls, call window.lm.saveState(stateObj) whenever controls change so user tweaks persist across reloads and follow-up turns, and use window.lm.theme / window.lm.onThemeChange(theme => ...) to redraw Canvas/WebGL on Light/Dark switches.',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Short human-readable title shown in the widget card header (do not duplicate inside html).',
      },
      subtitle: {
        type: 'string',
        description: 'Optional concise one-line description shown under the title in the card header.',
      },
      html: {
        type: 'string',
        description:
          'HTML body markup for the widget (no outer <!doctype>/<html> boilerplate and no redundant outer title/subtitle heading; inline <style>/<script> tags are supported as fallback).',
      },
      css: {
        type: 'string',
        description:
          'Optional CSS styles for the widget. Follow the Settings elevation ladder (--lm-settings-main-bg stage -> --lm-settings-card-bg sections -> --lm-settings-nested-bg nested tiles/canvases -> --lm-settings-control-bg controls) and keep layout compact with no internal scrollbars.',
      },
      js: {
        type: 'string',
        description:
          'Optional interactive JavaScript executed after HTML mounts. Use standard Web Platform APIs and window.lm ({ initialState, saveState, theme, onThemeChange }).',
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

    const initialState = parseInitialState(args?.initial_state);

    context?.onProgress?.({ stage: 'validating', title });

    const validation = await validateWidgetInSandbox({
      html,
      css,
      js,
      initialState,
      signal: context?.signal,
    });

    const height = clampWidgetHeight(validation.measuredHeight, DEFAULT_WIDGET_HEIGHT);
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
      message: `Rendered interactive widget: ${title}. The widget card will be displayed above your reply in the chat UI.`,
      attachment,
    };
  },
};
