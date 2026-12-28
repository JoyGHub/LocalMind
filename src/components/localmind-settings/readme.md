# localmind-settings



<!-- Auto Generated Below -->


## Properties

| Property                     | Attribute        | Description | Type      | Default     |
| ---------------------------- | ---------------- | ----------- | --------- | ----------- |
| `models` _(required)_        | --               |             | `any[]`   | `undefined` |
| `ollamaRunning` _(required)_ | `ollama-running` |             | `boolean` | `undefined` |
| `open`                       | `open`           |             | `boolean` | `false`     |


## Methods

### `hide() => Promise<void>`



#### Returns

Type: `Promise<void>`



### `show(initialTab?: string) => Promise<void>`



#### Parameters

| Name         | Type     | Description |
| ------------ | -------- | ----------- |
| `initialTab` | `string` |             |

#### Returns

Type: `Promise<void>`




## Dependencies

### Used by

 - [localmind-sidebar](../localmind-sidebar)

### Depends on

- [localmind-setting-tab](localmind-setting-tab)
- [localmind-settings-general](localmind-settings-general)
- [localmind-settings-instructions](localmind-settings-instructions)
- [localmind-settings-model](localmind-settings-model)
- [localmind-settings-cloud](localmind-settings-cloud)
- [localmind-settings-appearance](localmind-settings-appearance)
- [localmind-settings-memories](localmind-settings-memories)
- [localmind-settings-tts](localmind-settings-tts)
- [localmind-settings-code-execution](localmind-settings-code-execution)
- [localmind-settings-image-gen](localmind-settings-image-gen)
- [localmind-settings-upscaler](localmind-settings-upscaler)
- [localmind-settings-web-search](localmind-settings-web-search)
- [localmind-settings-serpapi](localmind-settings-serpapi)
- [localmind-settings-printing](localmind-settings-printing)
- [localmind-settings-voice](localmind-settings-voice)

### Graph
```mermaid
graph TD;
  localmind-settings --> localmind-setting-tab
  localmind-settings --> localmind-settings-general
  localmind-settings --> localmind-settings-instructions
  localmind-settings --> localmind-settings-model
  localmind-settings --> localmind-settings-cloud
  localmind-settings --> localmind-settings-appearance
  localmind-settings --> localmind-settings-memories
  localmind-settings --> localmind-settings-tts
  localmind-settings --> localmind-settings-code-execution
  localmind-settings --> localmind-settings-image-gen
  localmind-settings --> localmind-settings-upscaler
  localmind-settings --> localmind-settings-web-search
  localmind-settings --> localmind-settings-serpapi
  localmind-settings --> localmind-settings-printing
  localmind-settings --> localmind-settings-voice
  localmind-settings-web-search --> localmind-settings-web-search-provider
  localmind-settings-web-search --> localmind-settings-web-search-defaults
  localmind-sidebar --> localmind-settings
  style localmind-settings fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
