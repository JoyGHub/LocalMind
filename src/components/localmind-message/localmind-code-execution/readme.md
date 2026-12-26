# localmind-code-execution



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute          | Description | Type                                                                                                                                                                                    | Default     |
| ------------------- | ------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `assistantMessage`  | --                 |             | `Message`                                                                                                                                                                               | `undefined` |
| `call` _(required)_ | --                 |             | `ToolCall`                                                                                                                                                                              | `undefined` |
| `callIndex`         | `call-index`       |             | `number`                                                                                                                                                                                | `0`         |
| `executionMessage`  | --                 |             | `Message`                                                                                                                                                                               | `undefined` |
| `pendingApproval`   | `pending-approval` |             | `boolean`                                                                                                                                                                               | `false`     |
| `result`            | --                 |             | `{ language: string; stdout: string; stderr: string; exit_code: number; success: boolean; error: string; duration_ms: number; running?: boolean; denied?: boolean; sandbox?: string; }` | `null`      |
| `sandboxMode`       | `sandbox-mode`     |             | `"auto" \| "container" \| "local" \| "wasm"`                                                                                                                                            | `'wasm'`    |
| `untrustedReasons`  | --                 |             | `string[]`                                                                                                                                                                              | `[]`        |
| `variant`           | `variant`          |             | `"card" \| "step"`                                                                                                                                                                      | `'card'`    |


## Events

| Event                 | Description | Type                                                                                                   |
| --------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| `toolApprovalDecided` |             | `CustomEvent<{ assistantMessageId: string; callIndex: number; toolName: string; approved: boolean; }>` |


## Dependencies

### Used by

 - [localmind-message](..)
 - [localmind-work-summary](../localmind-work-summary)

### Depends on

- [localmind-code-download](../../localmind-code-download)

### Graph
```mermaid
graph TD;
  localmind-code-execution --> localmind-code-download
  localmind-message --> localmind-code-execution
  localmind-work-summary --> localmind-code-execution
  style localmind-code-execution fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
