import { registerIconLibrary } from '@shoelace-style/shoelace/dist/utilities/icon-library.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/icon-button/icon-button.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import '@shoelace-style/shoelace/dist/components/menu/menu.js';
import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import '@shoelace-style/shoelace/dist/components/range/range.js';
import '@shoelace-style/shoelace/dist/components/spinner/spinner.js';
import '@shoelace-style/shoelace/dist/components/progress-bar/progress-bar.js';
import '@shoelace-style/shoelace/dist/components/button/button.js';
import '@shoelace-style/shoelace/dist/components/input/input.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/alert/alert.js';
import '@shoelace-style/shoelace/dist/components/copy-button/copy-button.js';
import '@shoelace-style/shoelace/dist/components/details/details.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import '@shoelace-style/shoelace/dist/components/divider/divider.js';
import '@shoelace-style/shoelace/dist/components/textarea/textarea.js';
import '@shoelace-style/shoelace/dist/components/color-picker/color-picker.js';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/tag/tag.js';
import '@shoelace-style/shoelace/dist/components/card/card.js';
import '@shoelace-style/shoelace/dist/components/checkbox/checkbox.js';
import { installLocalApiFetchAuth } from '../services/api-auth';
import { settingsService } from '../services/settings.service';
import { initPlatformDetection } from '../utils/platform';

const PRELOAD_SHOELACE_ICONS = [
  'chevron-right',
  'shield-lock',
  'shield-exclamation',
  'shield-check',
  'exclamation-triangle',
  'play-fill',
  'check-circle',
  'x-circle',
  'question-circle',
  'stars',
  'arrow-return-left',
  'terminal',
  'bookmark-plus',
  'globe',
  'image',
  'box',
  'box-seam',
  'grid-3x3',
  'download',
  'slash-circle',
  'window',
  'code-slash',
  'arrows-fullscreen',
  'arrow-counterclockwise',
  'trash',
  'pencil-square',
  'file-diff',
  'bar-chart-line',
  'graph-up',
  'table',
  'zoom-in',
  'zoom-out',
  'file-earmark-zip',
  'arrows-expand',
  'check-lg',
  'copy',
  'x-lg',
];

registerIconLibrary('default', {
  resolver: name => `/assets/shoelace/icons/${name}.svg`,
});

const preloadCoreIcons = () => {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  for (const name of PRELOAD_SHOELACE_ICONS) {
    void fetch(`/assets/shoelace/icons/${name}.svg`).catch(() => {});
  }
};

export default () => {
  installLocalApiFetchAuth();
  initPlatformDetection();
  settingsService.init();
  preloadCoreIcons();
};
