# localmind-widget-card



<!-- Auto Generated Below -->


## Properties

| Property              | Attribute    | Description | Type               | Default     |
| --------------------- | ------------ | ----------- | ------------------ | ----------- |
| `messageId`           | `message-id` |             | `string`           | `''`        |
| `widget` _(required)_ | --           |             | `WidgetAttachment` | `undefined` |


## Events

| Event                       | Description | Type                                                                 |
| --------------------------- | ----------- | -------------------------------------------------------------------- |
| `fullscreenWidgetRequested` |             | `CustomEvent<{ widgetId: string; }>`                                 |
| `viewWidgetSourceRequested` |             | `CustomEvent<{ widgetId: string; }>`                                 |
| `widgetStateChange`         |             | `CustomEvent<{ widgetId: string; state: Record<string, unknown>; }>` |


## Dependencies

### Used by

 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-widget-card
  style localmind-widget-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
