# localmind-context-indicator



<!-- Auto Generated Below -->


## Properties

| Property         | Attribute        | Description | Type              | Default     |
| ---------------- | ---------------- | ----------- | ----------------- | ----------- |
| `attachedFiles`  | --               |             | `File[]`          | `[]`        |
| `contextWindow`  | `context-window` |             | `number`          | `32000`     |
| `draftText`      | `draft-text`     |             | `string`          | `''`        |
| `messages`       | --               |             | `Message[]`       | `[]`        |
| `projectSources` | --               |             | `ProjectSource[]` | `[]`        |
| `selectedModel`  | --               |             | `OllamaModel`     | `undefined` |


## Events

| Event                        | Description | Type                |
| ---------------------------- | ----------- | ------------------- |
| `newChatRequested`           |             | `CustomEvent<void>` |
| `openModelSettingsRequested` |             | `CustomEvent<void>` |


## Dependencies

### Used by

 - [localmind-composer](../localmind-composer)

### Graph
```mermaid
graph TD;
  localmind-composer --> localmind-context-indicator
  style localmind-context-indicator fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
