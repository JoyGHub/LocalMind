# localmind-user-message-edit



<!-- Auto Generated Below -->


## Properties

| Property         | Attribute         | Description | Type      | Default |
| ---------------- | ----------------- | ----------- | --------- | ------- |
| `hasAttachments` | `has-attachments` |             | `boolean` | `false` |
| `initialContent` | `initial-content` |             | `string`  | `''`    |


## Events

| Event        | Description | Type                  |
| ------------ | ----------- | --------------------- |
| `cancelEdit` |             | `CustomEvent<void>`   |
| `saveEdit`   |             | `CustomEvent<string>` |


## Dependencies

### Used by

 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-user-message-edit
  style localmind-user-message-edit fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
