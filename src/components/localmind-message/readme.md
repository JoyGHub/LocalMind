# localmind-message



<!-- Auto Generated Below -->


## Properties

| Property                       | Attribute                     | Description | Type                                         | Default     |
| ------------------------------ | ----------------------------- | ----------- | -------------------------------------------- | ----------- |
| `codeExecutionSandboxMode`     | `code-execution-sandbox-mode` |             | `"auto" \| "container" \| "local" \| "wasm"` | `'wasm'`    |
| `highlighted`                  | `highlighted`                 |             | `boolean`                                    | `false`     |
| `history`                      | --                            |             | `Message[]`                                  | `[]`        |
| `isLastMessage` _(required)_   | `is-last-message`             |             | `boolean`                                    | `undefined` |
| `isTemporary`                  | `is-temporary`                |             | `boolean`                                    | `false`     |
| `isWorkflowLive`               | `is-workflow-live`            |             | `boolean`                                    | `false`     |
| `isWritingAnswer` _(required)_ | `is-writing-answer`           |             | `boolean`                                    | `undefined` |
| `message` _(required)_         | --                            |             | `Message`                                    | `undefined` |
| `projectSourcesCount`          | `project-sources-count`       |             | `number`                                     | `0`         |
| `workflowMessages`             | --                            |             | `Message[]`                                  | `[]`        |


## Events

| Event                        | Description | Type                                                                                            |
| ---------------------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| `editUserMessageEvent`       |             | `CustomEvent<{ messageId: string; content: string; }>`                                          |
| `fullscreenDiagramRequested` |             | `CustomEvent<{ svg: string; title: string; fileName?: string; }>`                               |
| `fullscreenImageRequested`   |             | `CustomEvent<{ src: string; alt: string; fileName?: string; originalDownloadLabel?: string; }>` |
| `messageContentRevealed`     |             | `CustomEvent<{ messageId: string; }>`                                                           |


## Dependencies

### Used by

 - [localmind-app](../localmind-app)

### Depends on

- [localmind-question-card](localmind-question-card)
- [localmind-code-execution](localmind-code-execution)
- [localmind-package-install-approval](localmind-package-install-approval)
- [localmind-tool-approval-card](localmind-tool-approval-card)
- [localmind-generated-image-card](localmind-generated-image-card)
- [localmind-diagram-card](localmind-diagram-card)
- [localmind-chart-card](localmind-chart-card)
- [localmind-math-plot-card](localmind-math-plot-card)
- [localmind-widget-card](localmind-widget-card)
- [localmind-diff-card](localmind-diff-card)
- [localmind-pdf-card](localmind-pdf-card)
- [localmind-model-3d-card](localmind-model-3d-card)
- [localmind-model-search-card](localmind-model-search-card)
- [localmind-map](localmind-map)
- [localmind-user-message-edit](localmind-user-message-edit)
- [localmind-message-actions](localmind-message-actions)
- [localmind-work-summary](localmind-work-summary)

### Graph
```mermaid
graph TD;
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
  localmind-app --> localmind-message
  style localmind-message fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
