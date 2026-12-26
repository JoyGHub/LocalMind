# localmind-diff-card



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute           | Description | Type                   | Default     |
| ------------------- | ------------------- | ----------- | ---------------------- | ----------- |
| `diff` _(required)_ | --                  |             | `DiffAttachment`       | `undefined` |
| `fullscreen`        | `fullscreen`        |             | `boolean`              | `false`     |
| `initialViewMode`   | `initial-view-mode` |             | `"split" \| "unified"` | `undefined` |


## Events

| Event                     | Description | Type                                                                     |
| ------------------------- | ----------- | ------------------------------------------------------------------------ |
| `closeFullscreen`         |             | `CustomEvent<void>`                                                      |
| `fullscreenDiffRequested` |             | `CustomEvent<{ diff: DiffAttachment; viewMode: "split" \| "unified"; }>` |


## Dependencies

### Used by

 - [localmind-fullscreen-diff](../localmind-fullscreen-diff)
 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-fullscreen-diff --> localmind-diff-card
  localmind-message --> localmind-diff-card
  style localmind-diff-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
