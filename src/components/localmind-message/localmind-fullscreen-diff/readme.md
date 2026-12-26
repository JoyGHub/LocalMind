# localmind-fullscreen-diff



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute           | Description | Type                   | Default     |
| ------------------- | ------------------- | ----------- | ---------------------- | ----------- |
| `diff` _(required)_ | --                  |             | `DiffAttachment`       | `undefined` |
| `initialViewMode`   | `initial-view-mode` |             | `"split" \| "unified"` | `undefined` |


## Events

| Event             | Description | Type                |
| ----------------- | ----------- | ------------------- |
| `closeFullscreen` |             | `CustomEvent<void>` |


## Dependencies

### Used by

 - [localmind-app](../../localmind-app)

### Depends on

- [localmind-diff-card](../localmind-diff-card)

### Graph
```mermaid
graph TD;
  localmind-fullscreen-diff --> localmind-diff-card
  localmind-app --> localmind-fullscreen-diff
  style localmind-fullscreen-diff fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
