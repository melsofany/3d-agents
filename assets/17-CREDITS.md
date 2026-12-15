# Credits

The avatars and animations come from the **Microsoft Rocketbox** library (<https://github.com/microsoft/Microsoft-Rocketbox>, archived October 2026), released under the MIT License, Copyright (c) 2020 Microsoft. Its licence is kept unchanged in [LICENSE-ROCKETBOX.md](LICENSE-ROCKETBOX.md).

If you use the avatars in research, the original authors ask you to consider citing their paper:

> Gonzalez-Franco M, et al. (2020). *The Rocketbox Library and the Utility of
> Freely Available Rigged Avatars.* Frontiers in Virtual Reality 1:561558.
> doi:10.3389/frvir.2020.561558

This project is not affiliated with or endorsed by Microsoft. The conversion pipeline, loader and demo in this repository are MIT licensed separately (see [LICENSE](LICENSE)).

## Room materials

The surfaces in the office are photographed material sets from **ambientCG** (<https://ambientcg.com>), released under the **CC0 1.0 Universal** public-domain dedication: no attribution required, free for commercial use, no account.

| Surface | Asset | Resolution used |
| --- | --- | --- |
| Parquet floor | `WoodFloor070` (herringbone) | 2048 px colour + normal, 1024 px AO/roughness |
| Plaster walls | `Plaster001` | 2048 px colour, 1024 px normal + AO/roughness |
| Desk, bookcases, door | `Wood062` (walnut) | 1024 px |
| Sofa upholstery | `Fabric079` | 1024 px |
| Chair base, table legs, handle | `Metal032` (brushed steel) | 1024 px |

`vendor/addons/postprocessing/UnrealBloomPass.js` and `vendor/addons/shaders/LuminosityHighPassShader.js` are part of three.js r160 (MIT), copied from the upstream package so the app keeps running with no CDN.
