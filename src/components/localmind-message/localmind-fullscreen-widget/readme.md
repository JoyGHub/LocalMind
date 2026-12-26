# localmind-fullscreen-widget



<!-- Auto Generated Below -->


## Properties

| Property              | Attribute         | Description | Type               | Default     |
| --------------------- | ----------------- | ----------- | ------------------ | ----------- |
| `suppressEscape`      | `suppress-escape` |             | `boolean`          | `false`     |
| `widget` _(required)_ | --                |             | `WidgetAttachment` | `undefined` |


## Events

| Event                       | Description | Type                                                                 |
| --------------------------- | ----------- | -------------------------------------------------------------------- |
| `closeFullscreen`           |             | `CustomEvent<void>`                                                  |
| `viewWidgetSourceRequested` |             | `CustomEvent<{ widgetId: string; }>`                                 |
| `widgetStateChange`         |             | `CustomEvent<{ widgetId: string; state: Record<string, unknown>; }>` |


## Dependencies

### Used by

 - [localmind-app](../../localmind-app)

### Graph
```mermaid
graph TD;
  localmind-app --> localmind-fullscreen-widget
  style localmind-fullscreen-widget fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
