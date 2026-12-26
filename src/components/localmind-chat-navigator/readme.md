# localmind-chat-navigator



<!-- Auto Generated Below -->


## Properties

| Property          | Attribute          | Description | Type         | Default |
| ----------------- | ------------------ | ----------- | ------------ | ------- |
| `activeTurnId`    | `active-turn-id`   |             | `string`     | `null`  |
| `conversationKey` | `conversation-key` |             | `string`     | `''`    |
| `turns`           | --                 |             | `ChatTurn[]` | `[]`    |


## Events

| Event             | Description | Type                            |
| ----------------- | ----------- | ------------------------------- |
| `turnSelectEvent` |             | `CustomEvent<TurnSelectDetail>` |


## Dependencies

### Used by

 - [localmind-app](../localmind-app)

### Graph
```mermaid
graph TD;
  localmind-app --> localmind-chat-navigator
  style localmind-chat-navigator fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
