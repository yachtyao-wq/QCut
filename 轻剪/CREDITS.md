## 品牌标志

`assets/yangshipin.png` 来自[央视频官网](https://www.yangshipin.cn/)使用的[站点图标](https://sapi.yangshipin.cn/assets/2022/pcicon/favicon.ico)，采用其中原有的 48 × 48 PNG 图像。标志的相关权利归权利人所有。对外发布前请核实品牌使用许可。

## 演示素材

海岸漫游使用以下 Pexels 视频的静音剪辑片段，已调整时长、画面颜色、尺寸和帧率。示例素材遵循 [Pexels 许可](https://www.pexels.com/license/)。

- [海浪拍岸](https://www.pexels.com/video/drone-flying-over-cliffs-and-blue-ocean-with-waves-16298299/)
- [海岸悬崖](https://www.pexels.com/video/drone-footage-of-a-coast-8438424/)
- [沿海公路](https://www.pexels.com/video/road-and-sea-11610909/)
- [蓝色海湾](https://www.pexels.com/video/tropical-island-side-drone-zoomed-17488326/)
- [浪花与礁石](https://www.pexels.com/video/aerial-view-of-the-ocean-and-waves-crashing-on-the-rocks-15462304/)
- [海边日落](https://www.pexels.com/video/golden-sunset-at-the-beach-4068181/)

## 开源组件

- [webm-muxer](https://github.com/Vanilagy/webm-muxer) 5.1.4 用于封装 WebM，已调整尾帧时长计算，许可见 vendor/webm-muxer-LICENSE。

- [Lucide](https://lucide.dev/) 图标，许可见 vendor/lucide-LICENSE。
- [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) 5.2.2 用于封装 MP4，许可见 vendor/mp4-muxer-LICENSE。
- 本版调整了 mp4-muxer 的 MP4 编辑列表和时长写入逻辑，用于抵消 AAC 编码延迟。
- [Mediabunny 1.66.8](https://www.npmjs.com/package/mediabunny/v/1.66.8) 用于音轨解码、视频参数读取和连续录制分段的无损重封装。vendor/clip-reader.js 为未修改的上游源码经 esbuild 0.27.3 打包的子集，遵循 MPL 2.0，许可见 vendor/mediabunny-LICENSE。[获取对应源码](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz)，解压后见 package/src。

## 本机录制环境

Windows 使用 [Python 嵌入式发行版](https://www.python.org/downloads/release/python-31411/)，macOS 使用 [python-build-standalone](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215)。两者均通过 [imageio-ffmpeg](https://pypi.org/project/imageio-ffmpeg/0.8.2/) 提供独立的 [FFmpeg](https://ffmpeg.org/download.html) 可执行文件。构建时校验下载文件，具体来源和许可文本见 Windows 安装目录或 Mac 应用包 Contents/Resources 下的 `licenses/`。
