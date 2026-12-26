# localmind-composer



<!-- Auto Generated Below -->


## Properties

| Property                        | Attribute                 | Description | Type                                   | Default     |
| ------------------------------- | ------------------------- | ----------- | -------------------------------------- | ----------- |
| `chatHistory` _(required)_      | --                        |             | `Message[]`                            | `undefined` |
| `inline`                        | `inline`                  |             | `boolean`                              | `false`     |
| `isCompacting`                  | `is-compacting`           |             | `boolean`                              | `false`     |
| `isLoadingConversation`         | `is-loading-conversation` |             | `boolean`                              | `false`     |
| `isTemporary`                   | `is-temporary`            |             | `boolean`                              | `false`     |
| `isWritingAnswer` _(required)_  | `is-writing-answer`       |             | `boolean`                              | `undefined` |
| `models` _(required)_           | --                        |             | `OllamaModel[]`                        | `undefined` |
| `ollamaRunning`                 | `ollama-running`          |             | `boolean`                              | `undefined` |
| `projectSources`                | --                        |             | `ProjectSource[]`                      | `[]`        |
| `requestIsPending` _(required)_ | `request-is-pending`      |             | `boolean`                              | `undefined` |
| `selectedModel` _(required)_    | --                        |             | `OllamaModel`                          | `undefined` |
| `thinkingLevel`                 | `thinking-level`          |             | `"high" \| "low" \| "medium" \| "off"` | `'off'`     |


## Events

| Event                   | Description | Type                                                |
| ----------------------- | ----------- | --------------------------------------------------- |
| `cancelGenerationEvent` |             | `CustomEvent<void>`                                 |
| `modelSelectedEvent`    |             | `CustomEvent<OllamaModel>`                          |
| `promptEvent`           |             | `CustomEvent<{ text: string; files: File[]; }>`     |
| `thinkLevelEvent`       |             | `CustomEvent<"high" \| "low" \| "medium" \| "off">` |


## Dependencies

### Used by

 - [localmind-app](../localmind-app)
 - [localmind-project-view](../localmind-project-view)

### Depends on

- [localmind-welcome](../localmind-welcome)
- [localmind-attached-files](../localmind-attached-files)
- [localmind-audio-visualizer](../localmind-audio-visualizer)
- [localmind-cost-indicator](../localmind-cost-indicator)
- [localmind-context-indicator](../localmind-context-indicator)

### Graph
```mermaid
graph TD;
  localmind-composer --> localmind-welcome
  localmind-composer --> localmind-attached-files
  localmind-composer --> localmind-audio-visualizer
  localmind-composer --> localmind-cost-indicator
  localmind-composer --> localmind-context-indicator
  localmind-app --> localmind-composer
  localmind-project-view --> localmind-composer
  style localmind-composer fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
