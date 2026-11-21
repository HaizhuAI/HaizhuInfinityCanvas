# 制作素材包：从教程到可复用的媒体

2026-11-21，基于此前用户提供的 X 案例，并检索、核对开放素材的原始项目与许可。rc.32 的两个内置预设提供了角色描述和提示词，但都没有媒体文件。为避免把“增加提示词条数”当作“增加素材包”，本次每套制作包都有可安装的图片文件，模板引用本包的实际主体。

| 来源 | 采用的方法 |
| --- | --- |
| [Muse 角色图到成片实操](https://x.com/harrisonitsme/status/2119044513155158242) | 场景参考、身份设定和首帧任务应在一个工程里使用。实景包区分照片里的真实环境与后续需要生成的演员、道具。 |
| [3D 萌宠短片教程](https://x.com/delroy715/status/2123754998467264624) | 萌宠用稳定轮廓和低位推、拖、托等可完成的动作。将角色、物件和布景做成可以独立取用的素材。 |
| [Oil Art Landing 的公开案例](https://x.com/i_am_oil_oil/status/2123969800787640684) | 官网主视觉为真实 UI、标题和按钮留空间。把构图样张、主物与陪衬物分开，方便设计者换材质或叠加实际截图。 |
| [Blender Studio：《Spring》的资产与镜头制作文件](https://studio.blender.org/blog/spring-spring-open-content-overview/) · [Blender 资产目录](https://docs.blender.org/manual/en/3.6/files/asset_libraries/catalogs.html) | 角色、环境、道具和镜头阶段有不同用途。目录按创作任务组织，复用单个条目和载入整包都是一等操作。 |

## 媒体来源

**18 个实景包。** 使用 [Poly Haven 的 CC0 原始 HDRI](https://polyhaven.com/license)。逐件下载 2K HDR 文件并比对来源提供的 MD5，做色调映射并投影为两张普通透视图，另排出一张三镜取景板。素材不是网页缩略图。署名、原资产页、原件校验值及视角记录在对应的 `manifest.json`。取景板内的人物动作是原创拟拍说明，环境照片不代表已经拍出了那些人物动作。

**18 个插画与商品包。** 采用 [Microsoft Fluent UI Emoji 固定版本](https://github.com/microsoft/fluentui-emoji/tree/1ffb34c752ecf5d402f04cfb4b392c77f57c54bc) 的 36 张透明 3D 风格 PNG，按照六个萌宠小故事、六个商业主题和六个科普或官网主题组合。每包附独立前景素材和一张海柱排制的构图样张。它们是二维媒体，可用于提示图、分镜与页面拼贴。每个使用这些媒体的清单均附素材地址和完整 [MIT 声明](https://github.com/microsoft/fluentui-emoji/blob/1ffb34c752ecf5d402f04cfb4b392c77f57c54bc/LICENSE)。

**验收。** 全目录像素文件由应用服务本地提供。测试检查 36 套的 108 个媒体响应、图片格式、引用与署名，验收单个条目、重复载入和可移植包。桌面、开放服务和商业服务均打包同一份目录，浏览和安装不依赖素材源网站。
