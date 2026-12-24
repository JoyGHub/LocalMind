# localmind-code-execution



<!-- Auto Generated Below -->


## Properties

| Property            | Attribute | Description | Type                                                                                                                                                | Default     |
| ------------------- | --------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `call` _(required)_ | --        |             | `ToolCall`                                                                                                                                          | `undefined` |
| `executionMessage`  | --        |             | `Message`                                                                                                                                           | `undefined` |
| `result`            | --        |             | `{ language: string; stdout: string; stderr: string; exit_code: number; success: boolean; error: string; duration_ms: number; running?: boolean; }` | `null`      |


## Dependencies

### Used by

 - [localmind-message](..)

### Depends on

- [localmind-code-download](../../localmind-code-download)

### Graph
```mermaid
graph TD;
  localmind-code-execution --> localmind-code-download
  localmind-message --> localmind-code-execution
  style localmind-code-execution fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
