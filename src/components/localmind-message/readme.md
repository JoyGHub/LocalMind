# localmind-message



<!-- Auto Generated Below -->


## Properties

| Property                       | Attribute                     | Description | Type                                         | Default     |
| ------------------------------ | ----------------------------- | ----------- | -------------------------------------------- | ----------- |
| `codeExecutionSandboxMode`     | `code-execution-sandbox-mode` |             | `"auto" \| "container" \| "local" \| "wasm"` | `'wasm'`    |
| `executionMessages`            | --                            |             | `Message[]`                                  | `[]`        |
| `highlighted`                  | `highlighted`                 |             | `boolean`                                    | `false`     |
| `history`                      | --                            |             | `Message[]`                                  | `[]`        |
| `isLastMessage` _(required)_   | `is-last-message`             |             | `boolean`                                    | `undefined` |
| `isTemporary`                  | `is-temporary`                |             | `boolean`                                    | `false`     |
| `isWritingAnswer` _(required)_ | `is-writing-answer`           |             | `boolean`                                    | `undefined` |
| `message` _(required)_         | --                            |             | `Message`                                    | `undefined` |
| `projectSourcesCount`          | `project-sources-count`       |             | `number`                                     | `0`         |


## Events

| Event                       | Description | Type                                                            |
| --------------------------- | ----------- | --------------------------------------------------------------- |
| `continueWorkflowRequested` |             | `CustomEvent<{ assistantMessageId: string; }>`                  |
| `editUserMessageEvent`      |             | `CustomEvent<{ messageId: string; content: string; }>`          |
| `fullscreenImageRequested`  |             | `CustomEvent<{ src: string; alt: string; fileName?: string; }>` |


## Dependencies

### Used by

 - [localmind-app](../localmind-app)

### Depends on

- [localmind-question-card](localmind-question-card)
- [localmind-code-execution](localmind-code-execution)
- [localmind-package-install-approval](localmind-package-install-approval)
- [localmind-tool-approval-card](localmind-tool-approval-card)
- [localmind-tool-indicator](localmind-tool-indicator)
- [localmind-map](localmind-map)
- [localmind-user-message-edit](localmind-user-message-edit)
- [localmind-message-actions](localmind-message-actions)
- [localmind-generated-image-card](localmind-generated-image-card)
- [localmind-diagram-card](localmind-diagram-card)
- [localmind-fullscreen-diagram](localmind-fullscreen-diagram)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-question-card
  localmind-message --> localmind-code-execution
  localmind-message --> localmind-package-install-approval
  localmind-message --> localmind-tool-approval-card
  localmind-message --> localmind-tool-indicator
  localmind-message --> localmind-map
  localmind-message --> localmind-user-message-edit
  localmind-message --> localmind-message-actions
  localmind-message --> localmind-generated-image-card
  localmind-message --> localmind-diagram-card
  localmind-message --> localmind-fullscreen-diagram
  localmind-code-execution --> localmind-code-download
  localmind-message-actions --> localmind-message-stats
  localmind-message-actions --> localmind-message-share-card
  localmind-app --> localmind-message
  style localmind-message fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
