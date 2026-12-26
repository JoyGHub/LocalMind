# localmind-package-install-approval



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute          | Description | Type       | Default     |
| ------------------- | ------------------ | ----------- | ---------- | ----------- |
| `assistantMessage`  | --                 |             | `Message`  | `undefined` |
| `call` _(required)_ | --                 |             | `ToolCall` | `undefined` |
| `callIndex`         | `call-index`       |             | `number`   | `0`         |
| `pendingApproval`   | `pending-approval` |             | `boolean`  | `false`     |
| `resultMessage`     | --                 |             | `Message`  | `undefined` |
| `untrustedReasons`  | --                 |             | `string[]` | `[]`        |


## Events

| Event                 | Description | Type                                                                                                   |
| --------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| `toolApprovalDecided` |             | `CustomEvent<{ assistantMessageId: string; callIndex: number; toolName: string; approved: boolean; }>` |


## Dependencies

### Used by

 - [localmind-message](..)
 - [localmind-work-summary](../localmind-work-summary)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-package-install-approval
  localmind-work-summary --> localmind-package-install-approval
  style localmind-package-install-approval fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
