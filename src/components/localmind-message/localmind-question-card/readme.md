# localmind-question-card



<!-- Auto Generated Below -->


## Properties

| Property                        | Attribute      | Description | Type        | Default     |
| ------------------------------- | -------------- | ----------- | ----------- | ----------- |
| `allowCustom`                   | `allow-custom` |             | `boolean`   | `true`      |
| `assistantMessage` _(required)_ | --             |             | `Message`   | `undefined` |
| `callIndex`                     | `call-index`   |             | `number`    | `undefined` |
| `history`                       | --             |             | `Message[]` | `[]`        |
| `options`                       | --             |             | `string[]`  | `[]`        |
| `question`                      | `question`     |             | `string`    | `''`        |


## Events

| Event                  | Description | Type                                                           |
| ---------------------- | ----------- | -------------------------------------------------------------- |
| `userQuestionAnswered` |             | `CustomEvent<{ answer: string; assistantMessageId: string; }>` |


## Dependencies

### Used by

 - [localmind-message](..)
 - [localmind-work-summary](../localmind-work-summary)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-question-card
  localmind-work-summary --> localmind-question-card
  style localmind-question-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
