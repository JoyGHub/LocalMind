# localmind-ollama-status



<!-- Auto Generated Below -->


## Properties

| Property                     | Attribute        | Description | Type      | Default     |
| ---------------------------- | ---------------- | ----------- | --------- | ----------- |
| `collapsed`                  | `collapsed`      |             | `boolean` | `false`     |
| `ollamaRunning` _(required)_ | `ollama-running` |             | `boolean` | `undefined` |


## Events

| Event                    | Description | Type                |
| ------------------------ | ----------- | ------------------- |
| `ollamaStatusClickEvent` |             | `CustomEvent<void>` |


## Dependencies

### Used by

 - [localmind-sidebar](../localmind-sidebar)

### Graph
```mermaid
graph TD;
  localmind-sidebar --> localmind-ollama-status
  style localmind-ollama-status fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
