# localmind-generated-image-card



<!-- Auto Generated Below -->


## Properties

| Property             | Attribute | Description | Type                                                                                                                                                                                                                                                                                                                                  | Default     |
| -------------------- | --------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `image` _(required)_ | --        |             | `{ name: string; size?: string; url: string; type: "generated-image"; prompt?: string; modelName?: string; provider?: ImageGenProviderId; width?: number; height?: number; seed?: number; steps?: number; mode?: "txt2img" \| "img2img" \| "ref_edit"; strength?: number; costUsd?: number; compression?: CompressedImageMetadata; }` | `undefined` |


## Events

| Event        | Description | Type                                                                                                                                                                                                                                                                                                                                               |
| ------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `imageClick` |             | `CustomEvent<{ name: string; size?: string; url: string; type: "generated-image"; prompt?: string; modelName?: string; provider?: ImageGenProviderId; width?: number; height?: number; seed?: number; steps?: number; mode?: "txt2img" \| "img2img" \| "ref_edit"; strength?: number; costUsd?: number; compression?: CompressedImageMetadata; }>` |


## Dependencies

### Used by

 - [localmind-message](..)

### Graph
```mermaid
graph TD;
  localmind-message --> localmind-generated-image-card
  style localmind-generated-image-card fill:#f9f,stroke:#333,stroke-width:4px
```

----------------------------------------------

*Built with [StencilJS](https://stenciljs.com/)*
