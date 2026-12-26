# localmind-math-plot-card



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute    | Description | Type                 | Default     |
| ------------------- | ------------ | ----------- | -------------------- | ----------- |
| `fullscreen`        | `fullscreen` |             | `boolean`            | `false`     |
| `plot` _(required)_ | --           |             | `MathPlotAttachment` | `undefined` |


## Events

| Event                         | Description | Type                                         |
| ----------------------------- | ----------- | -------------------------------------------- |
| `closeFullscreen`             |             | `CustomEvent<void>`                          |
| `fullscreenMathPlotRequested` |             | `CustomEvent<{ plot: MathPlotAttachment; }>` |


## Dependencies

### Used by

 - [localmind-fullscreen-math-plot](../localmind-fullscreen-math-plot)
 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-fullscreen-math-plot --> localmind-math-plot-card
  localmind-message --> localmind-math-plot-card
  style localmind-math-plot-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
