# localmind-ollama-status-modal



<!-- Auto Generated Below -->


## Properties

| Property        | Attribute        | Description | Type      | Default |
| --------------- | ---------------- | ----------- | --------- | ------- |
| `ollamaRunning` | `ollama-running` |             | `boolean` | `false` |
| `open`          | `open`           |             | `boolean` | `false` |


## Events

| Event                     | Description | Type                                 |
| ------------------------- | ----------- | ------------------------------------ |
| `ollamaStatusChangeEvent` |             | `CustomEvent<{ running: boolean; }>` |


## Methods

### `hide() => Promise<void>`



#### Returns

Type: `Promise<void>`



### `show() => Promise<void>`



#### Returns

Type: `Promise<void>`




## Dependencies

### Used by

 - [localmind-sidebar](../localmind-sidebar)

### Graph
```mermaid
graph TD;
  localmind-sidebar --> localmind-ollama-status-modal
  style localmind-ollama-status-modal fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
