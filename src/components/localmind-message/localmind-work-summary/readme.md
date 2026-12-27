# localmind-work-summary



<!-- Auto Generated Below -->


## Properties

| Property                   | Attribute                     | Description | Type                                         | Default      |
| -------------------------- | ----------------------------- | ----------- | -------------------------------------------- | ------------ |
| `codeExecutionSandboxMode` | `code-execution-sandbox-mode` |             | `"auto" \| "container" \| "local" \| "wasm"` | `'wasm'`     |
| `doneLabel`                | `done-label`                  |             | `string`                                     | `''`         |
| `history`                  | --                            |             | `Message[]`                                  | `[]`         |
| `isLive`                   | `is-live`                     |             | `boolean`                                    | `false`      |
| `liveLabel`                | --                            |             | `StatusPart[]`                               | `[]`         |
| `liveLabelKey`             | `live-label-key`              |             | `string`                                     | `'thinking'` |
| `projectSourcesCount`      | `project-sources-count`       |             | `number`                                     | `0`          |
| `steps`                    | --                            |             | `WorkStep[]`                                 | `[]`         |
| `visible`                  | `visible`                     |             | `boolean`                                    | `true`       |


## Dependencies

### Used by

 - [localmind-message](..)

### Depends on

- [localmind-question-card](../localmind-question-card)
- [localmind-file-inspection](../localmind-file-inspection)
- [localmind-code-execution](../localmind-code-execution)
- [localmind-package-install-approval](../localmind-package-install-approval)
- [localmind-tool-approval-card](../localmind-tool-approval-card)
- [localmind-agent-status](../../localmind-agent-status)

### Graph
```mermaid
graph TD;
  localmind-work-summary --> localmind-question-card
  localmind-work-summary --> localmind-file-inspection
  localmind-work-summary --> localmind-code-execution
  localmind-work-summary --> localmind-package-install-approval
  localmind-work-summary --> localmind-tool-approval-card
  localmind-work-summary --> localmind-agent-status
  localmind-code-execution --> localmind-code-download
  localmind-message --> localmind-work-summary
  style localmind-work-summary fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
