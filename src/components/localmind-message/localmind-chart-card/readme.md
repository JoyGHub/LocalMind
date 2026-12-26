# localmind-chart-card



<!-- Auto Generated Below -->


## Properties

| Property             | Attribute    | Description | Type              | Default     |
| -------------------- | ------------ | ----------- | ----------------- | ----------- |
| `chart` _(required)_ | --           |             | `ChartAttachment` | `undefined` |
| `fullscreen`         | `fullscreen` |             | `boolean`         | `false`     |


## Events

| Event                      | Description | Type                                       |
| -------------------------- | ----------- | ------------------------------------------ |
| `closeFullscreen`          |             | `CustomEvent<void>`                        |
| `fullscreenChartRequested` |             | `CustomEvent<{ chart: ChartAttachment; }>` |


## Dependencies

### Used by

 - [localmind-fullscreen-chart](../localmind-fullscreen-chart)
 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-fullscreen-chart --> localmind-chart-card
  localmind-message --> localmind-chart-card
  style localmind-chart-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
