# localmind-message



<!-- Auto Generated Below -->


## Properties

| Property                       | Attribute           | Description | Type        | Default     |
| ------------------------------ | ------------------- | ----------- | ----------- | ----------- |
| `executionMessages`            | --                  |             | `Message[]` | `[]`        |
| `history`                      | --                  |             | `Message[]` | `[]`        |
| `isLastMessage` _(required)_   | `is-last-message`   |             | `boolean`   | `undefined` |
| `isWritingAnswer` _(required)_ | `is-writing-answer` |             | `boolean`   | `undefined` |
| `message` _(required)_         | --                  |             | `Message`   | `undefined` |


## Dependencies

### Used by

 - [localmind-app](../localmind-app)

### Depends on

- [localmind-code-download](../localmind-code-download)
- [localmind-question-card](../localmind-question-card)
- [localmind-map](../localmind-map)
- [localmind-fullscreen-image](../localmind-fullscreen-image)
- [localmind-fullscreen-diagram](../localmind-fullscreen-diagram)
- [localmind-message-actions](../localmind-message-actions)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-code-download
  localmind-message --> localmind-question-card
  localmind-message --> localmind-map
  localmind-message --> localmind-fullscreen-image
  localmind-message --> localmind-fullscreen-diagram
  localmind-message --> localmind-message-actions
  localmind-message-actions --> localmind-message-stats
  localmind-message-actions --> localmind-message-share-card
  localmind-app --> localmind-message
  style localmind-message fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
