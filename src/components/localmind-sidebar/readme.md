# localmind-sidebar



<!-- Auto Generated Below -->


## Properties

| Property                     | Attribute        | Description | Type      | Default     |
| ---------------------------- | ---------------- | ----------- | --------- | ----------- |
| `collapsed`                  | `collapsed`      |             | `boolean` | `false`     |
| `models` _(required)_        | --               |             | `any[]`   | `undefined` |
| `ollamaRunning` _(required)_ | `ollama-running` |             | `boolean` | `undefined` |


## Events

| Event                | Description | Type                |
| -------------------- | ----------- | ------------------- |
| `modelsCardEvent`    |             | `CustomEvent<void>` |
| `newChatEvent`       |             | `CustomEvent<void>` |
| `projectChangeEvent` |             | `CustomEvent<void>` |
| `sidebarToggleEvent` |             | `CustomEvent<void>` |


## Methods

### `openSettingsTab(tab?: string) => Promise<void>`



#### Parameters

| Name  | Type     | Description |
| ----- | -------- | ----------- |
| `tab` | `string` |             |

#### Returns

Type: `Promise<void>`




## Dependencies

### Used by

 - [localmind-app](../localmind-app)

### Depends on

- [localmind-history](../localmind-history)
- [localmind-ollama-status](../localmind-ollama-status)
- [localmind-settings](../localmind-settings)
- [localmind-about-modal](../localmind-about-modal)
- [localmind-ollama-status-modal](../localmind-ollama-status-modal)
- [localmind-create-project-modal](../localmind-create-project-modal)
- [localmind-rename-modal](../localmind-rename-modal)
- [localmind-delete-modal](../localmind-delete-modal)
- [localmind-search-conversations-modal](../localmind-search-conversations-modal)

### Graph
```mermaid
graph TD;
  localmind-sidebar --> localmind-history
  localmind-sidebar --> localmind-ollama-status
  localmind-sidebar --> localmind-settings
  localmind-sidebar --> localmind-about-modal
  localmind-sidebar --> localmind-ollama-status-modal
  localmind-sidebar --> localmind-create-project-modal
  localmind-sidebar --> localmind-rename-modal
  localmind-sidebar --> localmind-delete-modal
  localmind-sidebar --> localmind-search-conversations-modal
  localmind-history --> localmind-rename-modal
  localmind-history --> localmind-delete-modal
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
  localmind-app --> localmind-sidebar
  style localmind-sidebar fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
