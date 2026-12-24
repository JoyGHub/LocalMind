# localmind-cost-indicator



<!-- Auto Generated Below -->


## Properties

| Property         | Attribute        | Description | Type              | Default     |
| ---------------- | ---------------- | ----------- | ----------------- | ----------- |
| `attachedFiles`  | --               |             | `File[]`          | `[]`        |
| `contextWindow`  | `context-window` |             | `number`          | `8192`      |
| `draftText`      | `draft-text`     |             | `string`          | `''`        |
| `messages`       | --               |             | `Message[]`       | `[]`        |
| `projectSources` | --               |             | `ProjectSource[]` | `[]`        |
| `selectedModel`  | --               |             | `OllamaModel`     | `undefined` |


## Events

| Event                        | Description | Type                |
| ---------------------------- | ----------- | ------------------- |
| `openCloudSettingsRequested` |             | `CustomEvent<void>` |


## Dependencies

### Used by

 - [localmind-composer](../localmind-composer)

### Graph
```mermaid
graph TD;
  localmind-composer --> localmind-cost-indicator
  style localmind-cost-indicator fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
