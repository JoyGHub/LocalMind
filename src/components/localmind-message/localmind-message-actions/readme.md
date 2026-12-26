# localmind-message-actions



<!-- Auto Generated Below -->


## Properties

| Property        | Attribute         | Description | Type      | Default     |
| --------------- | ----------------- | ----------- | --------- | ----------- |
| `isLastMessage` | `is-last-message` |             | `boolean` | `undefined` |
| `message`       | --                |             | `Message` | `undefined` |
| `visible`       | `visible`         |             | `boolean` | `undefined` |


## Events

| Event                  | Description | Type                             |
| ---------------------- | ----------- | -------------------------------- |
| `editRequestedEvent`   |             | `CustomEvent<string>`            |
| `listenRequestedEvent` |             | `CustomEvent<{ text: string; }>` |
| `retryRequestedEvent`  |             | `CustomEvent<string>`            |


## Dependencies

### Used by

 - [localmind-message](..)

### Depends on

- [localmind-message-stats](../localmind-message-stats)

### Graph
```mermaid
graph TD;
  localmind-message-actions --> localmind-message-stats
  localmind-message --> localmind-message-actions
  style localmind-message-actions fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
