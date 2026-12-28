# my-component



<!-- Auto Generated Below -->


## Dependencies

### Depends on

- [localmind-splash](../localmind-splash)
- [localmind-attachment-overlay](../localmind-attachment-overlay)
- [localmind-sidebar](../localmind-sidebar)
- [localmind-snowfall](../localmind-snowfall)
- [localmind-project-view](../localmind-project-view)
- [localmind-compaction-divider](../localmind-message/localmind-compaction-divider)
- [localmind-message](../localmind-message)
- [localmind-agent-status](../localmind-agent-status)
- [localmind-chat-navigator](../localmind-chat-navigator)
- [localmind-composer](../localmind-composer)
- [localmind-listen-card](../localmind-listen-card)
- [localmind-models](../localmind-models)
- [localmind-fullscreen-image](../localmind-message/localmind-fullscreen-image)
- [localmind-fullscreen-diagram](../localmind-message/localmind-fullscreen-diagram)
- [localmind-fullscreen-diff](../localmind-message/localmind-fullscreen-diff)
- [localmind-fullscreen-chart](../localmind-message/localmind-fullscreen-chart)
- [localmind-fullscreen-math-plot](../localmind-message/localmind-fullscreen-math-plot)
- [localmind-fullscreen-pdf](../localmind-message/localmind-fullscreen-pdf)
- [localmind-fullscreen-widget](../localmind-message/localmind-fullscreen-widget)
- [localmind-widget-source-modal](../localmind-message/localmind-widget-source-modal)

### Graph
```mermaid
graph TD;
  localmind-app --> localmind-splash
  localmind-app --> localmind-attachment-overlay
  localmind-app --> localmind-sidebar
  localmind-app --> localmind-snowfall
  localmind-app --> localmind-project-view
  localmind-app --> localmind-compaction-divider
  localmind-app --> localmind-message
  localmind-app --> localmind-agent-status
  localmind-app --> localmind-chat-navigator
  localmind-app --> localmind-composer
  localmind-app --> localmind-listen-card
  localmind-app --> localmind-models
  localmind-app --> localmind-fullscreen-image
  localmind-app --> localmind-fullscreen-diagram
  localmind-app --> localmind-fullscreen-diff
  localmind-app --> localmind-fullscreen-chart
  localmind-app --> localmind-fullscreen-math-plot
  localmind-app --> localmind-fullscreen-pdf
  localmind-app --> localmind-fullscreen-widget
  localmind-app --> localmind-widget-source-modal
  localmind-sidebar --> localmind-history
  localmind-sidebar --> localmind-ollama-status
  localmind-sidebar --> localmind-settings
  localmind-sidebar --> localmind-about-modal
  localmind-sidebar --> localmind-ollama-status-modal
  localmind-sidebar --> localmind-create-project-modal
  localmind-sidebar --> localmind-rename-modal
  localmind-sidebar --> localmind-delete-modal
  localmind-sidebar --> localmind-search-conversations-modal
  localmind-history --> localmind-rename-modal
  localmind-history --> localmind-delete-modal
  localmind-settings --> localmind-setting-tab
  localmind-settings --> localmind-settings-general
  localmind-settings --> localmind-settings-instructions
  localmind-settings --> localmind-settings-model
  localmind-settings --> localmind-settings-cloud
  localmind-settings --> localmind-settings-appearance
  localmind-settings --> localmind-settings-memories
  localmind-settings --> localmind-settings-tts
  localmind-settings --> localmind-settings-code-execution
  localmind-settings --> localmind-settings-image-gen
  localmind-settings --> localmind-settings-upscaler
  localmind-settings --> localmind-settings-web-search
  localmind-settings --> localmind-settings-serpapi
  localmind-settings --> localmind-settings-printing
  localmind-settings --> localmind-settings-voice
  localmind-settings-web-search --> localmind-settings-web-search-provider
  localmind-settings-web-search --> localmind-settings-web-search-defaults
  localmind-project-view --> localmind-composer
  localmind-project-view --> localmind-rename-modal
  localmind-project-view --> localmind-delete-modal
  localmind-project-view --> localmind-project-sources-modal
  localmind-composer --> localmind-welcome
  localmind-composer --> localmind-attached-files
  localmind-composer --> localmind-audio-visualizer
  localmind-composer --> localmind-cost-indicator
  localmind-composer --> localmind-context-indicator
  localmind-project-sources-modal --> localmind-project-source-entry-modal
  localmind-message --> localmind-question-card
  localmind-message --> localmind-code-execution
  localmind-message --> localmind-package-install-approval
  localmind-message --> localmind-tool-approval-card
  localmind-message --> localmind-generated-image-card
  localmind-message --> localmind-diagram-card
  localmind-message --> localmind-chart-card
  localmind-message --> localmind-math-plot-card
  localmind-message --> localmind-widget-card
  localmind-message --> localmind-diff-card
  localmind-message --> localmind-pdf-card
  localmind-message --> localmind-model-3d-card
  localmind-message --> localmind-model-search-card
  localmind-message --> localmind-map
  localmind-message --> localmind-user-message-edit
  localmind-message --> localmind-message-actions
  localmind-message --> localmind-work-summary
  localmind-code-execution --> localmind-code-download
  localmind-message-actions --> localmind-message-stats
  localmind-work-summary --> localmind-file-inspection
  localmind-work-summary --> localmind-system-info
  localmind-work-summary --> localmind-code-execution
  localmind-work-summary --> localmind-package-install-approval
  localmind-work-summary --> localmind-tool-approval-card
  localmind-work-summary --> localmind-agent-status
  localmind-models --> localmind-model-overview
  localmind-models --> localmind-model-table
  localmind-models --> localmind-model-catalog
  localmind-models --> localmind-model-download-section
  localmind-models --> localmind-model-delete-dialog
  localmind-fullscreen-diff --> localmind-diff-card
  localmind-fullscreen-chart --> localmind-chart-card
  localmind-fullscreen-math-plot --> localmind-math-plot-card
  style localmind-app fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
