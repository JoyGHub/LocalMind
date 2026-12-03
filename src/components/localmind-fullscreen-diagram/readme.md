# localmind-fullscreen-diagram



<!-- Auto Generated Below -->


## Properties

| Property           | Attribute       | Description | Type     | Default                |
| ------------------ | --------------- | ----------- | -------- | ---------------------- |
| `diagramTitle`     | `diagram-title` |             | `string` | `'Fullscreen diagram'` |
| `fileName`         | `file-name`     |             | `string` | `undefined`            |
| `svg` _(required)_ | `svg`           |             | `string` | `undefined`            |


## Events

| Event             | Description | Type                |
| ----------------- | ----------- | ------------------- |
| `closeFullscreen` |             | `CustomEvent<void>` |


## Dependencies

### Used by

 - [localmind-message](../localmind-message)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-fullscreen-diagram
  style localmind-fullscreen-diagram fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
