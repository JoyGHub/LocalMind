# localmind-tool-approval-card



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute          | Description | Type        | Default     |
| ------------------- | ------------------ | ----------- | ----------- | ----------- |
| `assistantMessage`  | --                 |             | `Message`   | `undefined` |
| `call` _(required)_ | --                 |             | `ToolCall`  | `undefined` |
| `callIndex`         | `call-index`       |             | `number`    | `0`         |
| `history`           | --                 |             | `Message[]` | `[]`        |
| `pendingApproval`   | `pending-approval` |             | `boolean`   | `false`     |
| `reason`            | `reason`           |             | `string`    | `undefined` |
| `resultMessage`     | --                 |             | `Message`   | `undefined` |
| `untrustedReasons`  | --                 |             | `string[]`  | `[]`        |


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
  localmind-message --> localmind-tool-approval-card
  localmind-work-summary --> localmind-tool-approval-card
  style localmind-tool-approval-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
