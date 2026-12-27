import { Config } from '@stencil/core';

export const config: Config = {
  globalStyle: 'src/global/app.css',
  globalScript: 'src/global/app.ts',
  taskQueue: 'async',
  namespace: 'localmind',
  testing: {
    moduleNameMapper: {
      '^marked$': '<rootDir>/node_modules/marked/lib/marked.umd.js',
    },
  },
  outputTargets: [
    {
      type: 'dist',
      esmLoaderPath: '../loader',
    },
    {
      type: 'dist-custom-elements',
      customElementsExportBehavior: 'auto-define-custom-elements',
      externalRuntime: false,
    },
    {
      type: 'docs-readme',
    },
    {
      type: 'www',
      serviceWorker: null,
      copy: [
        {
          src: 'assets',
          dest: 'assets',
        },
        {
          src: '../node_modules/@shoelace-style/shoelace/dist/assets',
          dest: 'assets/shoelace',
        },
        {
          src: '../node_modules/pdfjs-dist/build/pdf.worker.min.js',
          dest: 'assets/pdf.worker.min.js',
        },
        {
          src: '../node_modules/maplibre-gl/dist/maplibre-gl.css',
          dest: 'assets/maplibre-gl.css',
        },
        {
          src: '../node_modules/mermaid/dist/mermaid.min.js',
          dest: 'assets/mermaid.min.js',
        },
        {
          src: '../node_modules/katex/dist/katex.min.css',
          dest: 'assets/katex/katex.min.css',
        },
        {
          src: '../node_modules/katex/dist/fonts',
          dest: 'assets/katex/fonts',
        },
      ],
    },
  ],
};
