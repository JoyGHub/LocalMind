# localmind-diagram-card



<!-- Auto Generated Below -->


## Properties

| Property               | Attribute    | Description | Type                                                       | Default     |
| ---------------------- | ------------ | ----------- | ---------------------------------------------------------- | ----------- |
| `diagram` _(required)_ | --           |             | `{ type: "diagram"; title: string; mermaidCode: string; }` | `undefined` |
| `messageId`            | `message-id` |             | `string`                                                   | `''`        |


## Events

| Event               | Description | Type                                                             |
| ------------------- | ----------- | ---------------------------------------------------------------- |
| `fullscreenDiagram` |             | `CustomEvent<{ svg: string; title: string; fileName: string; }>` |


## Dependencies

### Used by

 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-diagram-card
  style localmind-diagram-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
