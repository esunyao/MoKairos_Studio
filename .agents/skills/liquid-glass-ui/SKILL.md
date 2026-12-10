---
name: liquid-glass-ui
description: MoKairos Studio 视觉设计系统、FlClash 级自研 GLSL 液态玻璃引擎、SurfaceLevel 明度阶梯与物理弹簧玻璃菜单开发规范。任何涉及 packages/mokairos_ui、shaders/ 或外观外壳交互的任务必须严格遵守。
---

# 液态玻璃、SurfaceLevel 与弹簧菜单规范

## 1. 液态玻璃架构红线（借鉴 FlClash，禁止 DietClient 式第三方玻璃库）

- **零第三方玻璃库**：不引入 `liquid_glass_easy` 等外部截屏玻璃库，统一使用仓内自研 `shaders/liquid_glass.frag` + `LiquidGlassHost`（`ContainerLayer` 合成期统一图集捕获）。
- **四端全覆盖策略**：
  - `LiquidGlassHost` 将玻璃面板背后的绘制重放至离屏 `ui.Image` Atlas，面板使用 `Paint()..shader = fragmentShader` 采样该 Atlas，**不要**用 `ui.ImageFilter.isShaderFilterSupported` 封杀 Windows/Linux Skia 与 Web 端的 Shader 折射。
  - 在 Skia 后端（`!ui.ImageFilter.isShaderFilterSupported`）**必须保持 `carry = false`**（不复用上一帧整张 Atlas 纹理做增量拷贝），防止 Skia 持链导致每帧内存递增。
  - 若运行环境（如无 GPU/受限 Web 后端）加载 `FragmentProgram.fromAsset` 失败，必须自动无缝降级为 `_frostFrom` 磨砂绘制，严禁抛异常或黑块。
- **三档材质与无障碍回退**：支持 `off`（普通工程实底）/ `standard`（轻量折射，关闭色散与双层 Haze）/ `ultra`（全物理折射、RGB 色散、双层 Haze、暗轮廓线与 `LiquidGlassRim`）。高对比度或减少透明度无障碍模式下自动回退实体层次。
- **克制使用边界**：液态玻璃仅用于浮层元素（顶栏胶囊、多选对齐浮条、右键/下拉菜单、版本侧滑抽屉、模态对话框与全局 Toast）；密排长列表、属性表单、代码编辑区与画布内部严禁套用玻璃。

## 2. SurfaceLevel 四级层次原则

- 严格沿用 `SurfaceLevel`（`page` → `card` → `block` → `inset`）与 `SurfaceScope` 自动抬升，以明度阶梯而非繁杂 1px 边框勾勒结构。
- 浮层（弹窗/菜单/抽屉/Toast）使用 `SurfaceLevel.floatingOf` 与 `ElevatedSurfaceTheme`；暗色模式下绝不向下跌落明度层级。
- 品牌主色保留 MoKairos 基因：暗色默认 `Dark Studio`（`#0D1117` + `#00D4FF`），浅色适配 `Light Precision`（`#F4F6F9` + `#2563EB`）。

## 3. FlClash 风格弹簧菜单与右键菜单

- 下拉弹出菜单与右键菜单统一基于 `MkPopupRoute` + `_RenderPopupMorph`（`SpringCurve` 物理弹簧展开/收回）与 `MkContextMenuRegion`。
- 从按钮展开的菜单关闭时须平滑缩回源控件；在光标处右键唤起的菜单关闭时向光标点缩放淡出（`LiquidGlassFade`），保持玻璃连续采样不断裂。
- 支持桌面右键、`Shift+F10` / `ContextMenu` 键、快捷键标签展示、危险项红标、视口边界防溢出与二级子菜单原地弹簧展开/折叠。
- Web 端全局抑制浏览器默认右键菜单（仅在输入框与代码编辑器内保留或交由编辑器自身接管）。

## 4. `packages/mokairos_ui` 纯净度约束

- `packages/mokairos_ui` 严禁导入 `lib/` 或 `flutter_riverpod`。
- 所有第三方 UI/图标/编辑器包类型必须封在内部，对外仅暴露稳定语义接口；通过 `ui_layering_test.dart` 自动守卫。
