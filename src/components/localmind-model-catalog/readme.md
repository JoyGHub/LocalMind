# localmind-model-catalog



<!-- Auto Generated Below -->


## Properties

| Property          | Attribute       | Description | Type            | Default |
| ----------------- | --------------- | ----------- | --------------- | ------- |
| `installedModels` | --              |             | `OllamaModel[]` | `[]`    |
| `selectedSlug`    | `selected-slug` |             | `string`        | `null`  |


## Events

| Event                | Description | Type                  |
| -------------------- | ----------- | --------------------- |
| `modelsUpdatedEvent` |             | `CustomEvent<void>`   |
| `selectModelEvent`   |             | `CustomEvent<string>` |


## Dependencies

### Used by

 - [localmind-models](../localmind-models)

### Graph
```mermaid
graph TD;
  localmind-models --> localmind-model-catalog
  style localmind-model-catalog fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
