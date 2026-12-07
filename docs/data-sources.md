# 数据来源和许可

项目的 MIT 许可证适用于项目自编源码和文档。第三方库、行政区划、DEM、卫星影像和地图截图适用各自来源条款。仓库存放代码、来源清单和示例截图，批量模型、原始瓦片和缓存由构建脚本在本机生成。

| 用途 | 来源与适用条件 |
| --- | --- |
| 区划查询目录 | [cn-division](https://github.com/kk-418/cn-division) 的名称和行政代码快照。随附 `studio/national-catalogue-LICENSE.txt`。 |
| 地区边界样例 | [GeoCode-Release](https://github.com/zzhonglei/GeoCode-Release/tree/main/contributions/china-admin-boundaries)。快照声明 WGS84，注明天地图来源，未披露边界时点。仓库的 MIT 声明随源下载，地理数据使用条件及现势性需依来源核验。`source-snapshot.json` 锁定文件内容。 |
| DEM | [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)，源数据归属见 [Tilezen 署名说明](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)。模型内记录所用瓦片和哈希。 |
| 影像 | EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)。2016 合成影像采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，并遵循 [EOX 服务条款和署名](https://cloudless.eox.at/documentation/faq)。样图使用了裁切、光照和海拔设色。 |
| 在线演示历史试点 | 部分旧试点使用 geoBoundaries / © OpenStreetMap contributors，以及历史 DEM。各地区独立署名，见制图参数内的元数据。 |
| 前端依赖 | Three.js、jsPDF、JSZip、Papa Parse。授权文本随 `studio/vendor`、`studio/lib` 提供。JSZip 此处按其 MIT 选项分发。 |

草湖市的 6 镇 4 乡名录已补齐，完整市域待核实。东莞镇街矢量坐标系和时点待核实。重庆、喀什、和田的新区划线位缺口详见 `studio/region-updates.json`。公开演示使用采样后的地形网格和历史数据，用于教学制图。
