# 地形制图工作台 · Terrain Map Studio

用真实高程、卫星影像和行政区划，在浏览器中制作可旋转、可查海拔、可导出的三维专题地图。适合学习从 GIS 数据到 WebGL 成图的完整流程。

个人项目 · [ryanjiang830-hub](https://github.com/ryanjiang830-hub) 发布和维护。第三方地理数据及依赖的署名见数据来源说明。

[在线演示](https://terrain-map-studio-review.blissfulcarousel6.chatgpt.site/) · [数据来源和许可](docs/data-sources.md) · [English quick start](#english-quick-start)

![三维制图工作台的实际截图，地图显示深圳市的地表高程和区划](docs/preview.png)

## 体验与复现

- 在「真实比例 1×」和「近看地形」下观察起伏。打开「查海拔」，点击地表读取 DEM 插值高程和经纬度。海拔色带在切换垂直倍率时采用相同的 DEM 米值。
- 搜索地区，勾选区名，调整光照和视角。可导出 PNG、PDF，或将多张地图和参数清单打包为 ZIP。
- 人口和火点数据可在浏览器内导入。公开演示使用现有的 399 个地区缓存，覆盖与时效限制见页面数据说明。

### 在本地构建深圳演示

需要 Python 3.10+、支持 WebGL 2 的浏览器。首次构建会从上游下载区界和栅格数据，约数十 MB。先查阅各数据源的使用条款。

```sh
python -m pip install -r requirements.txt
python setup_demo.py
python -m http.server 8000 --bind 127.0.0.1 --directory build/demo-440300
```

打开 [http://127.0.0.1:8000](http://127.0.0.1:8000/)，点「查海拔」试试地表查询。构建完成后，该示例可在本机离线运行。`python setup_demo.py --code 540100` 可构建拉萨示例，按脚本打印的目录启动服务。

## 源码导读

| 模块 | 学习入口 |
| --- | --- |
| 区划切网 | `studio/prepare-national.py` 与 `prepare-relief.py` 将区划投影为 Web Mercator，裁切网格并验证面积和侧面接缝。 |
| 高程与影像 | `studio/bake-national.py` 读取 Terrarium 高程瓦片，插值入网格，并缓存投影对齐的 Sentinel-2 影像。 |
| 可交互渲染 | `studio/relief.js` 使用 Three.js 绘制地表、区界、光照和视角，`elevation-colors.js` 按原始 DEM 高程着色。 |
| 选区和出图 | `studio/city-workflow.js` 负责地区与标注，`thematic-layers.js` 负责导入专题，`map-exports.js` 负责文件编码与批量导出。 |

1× 以地区中心纬度处的水平单位换算高度，在较大的省域仍有投影尺度差。成图适合教学和可视化。区界和影像年份、地图精度与缺失数据以页面说明为准。

## English quick start

Terrain Map Studio is a Three.js workbench for building and exporting terrain maps from a DEM, satellite imagery and administrative boundaries. Run the three commands above to build and serve a Shenzhen demo. The repository contains the application and build scripts. Geodata is acquired separately from its providers and remains subject to the terms in [Data sources](docs/data-sources.md).

项目源码采用 MIT 许可。如果它对你的学习或项目有帮助，欢迎 Star 或提交可复现的问题和改进建议。
