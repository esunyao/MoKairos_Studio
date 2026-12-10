# 视觉系统、自研液态玻璃与弹簧菜单设计规格

本规格作为 `packages/mokairos_ui`（M3 起落地）与全应用外壳的唯一公开视觉标准。**1920×1080 客户端画布内部严格受 [protocol.md](protocol.md) 双色板隔离约束，不受本文件装饰性材质影响。**

## 1. 双主题语义 Token 与字体栈

| 语义角色 | 暗色默认 `Dark Studio` | 浅色适配 `Light Precision` | 用途说明 |
| :--- | :--- | :--- | :--- |
| **工作台基底 (`page`)** | `#0D1117` | `#F4F6F9` | 窗口底板、画布外围工作区 |
| **面板层 (`card`)** | `#141923` | `#FFFFFF` | 侧栏卡片、工程大厅卡片、浅色浮层 |
| **块级层 (`block`)** | `#1B2230` | `#F8FAFC` | 卡片内未选分段、控件井、暗色浮层 |
| **内嵌层 (`inset`)** | `#232C3D` | `#EEF2F7` | 徽标井、滑轨、紧凑标签 |
| **主强调色 (`primary`)** | `#00D4FF` (`on: #06131A`) | `#2563EB` (`on: #FFFFFF`) | 选中态、焦点环、主 CTA |
| **状态语义色** | 绿 `#22C55E` / 琥珀 `#F59E0B` / 红 `#EF4444` | 绿 `#16A34A` / 琥珀 `#D97706` / 红 `#DC2626` | 协议预检、带宽报警、危险操作 |
| **主/次文字** | `#F1F5F9` / `#94A3B8` / `#64748B` | `#0F172A` / `#475569` / `#94A3B8` | 标题、标签与辅助说明 |

- **字体栈**：界面中文/西文优先系统无衬线字体回退；数字坐标（启用 `tabularFigures`）、3 字节短名、CRC16 日志与代码编辑器统一使用仓内内置 `JetBrainsMono`（`assets/fonts/JetBrainsMono-Regular.ttf`）。
- **布局基准**：顶栏 `AppTitleBar` 高度 `44 dp`、远左 `ToolRail` 宽度 `44 dp`、左侧面板 `240 dp`、右侧检查器 `276 dp`；采用 `LayoutBuilder` 逻辑尺寸约束，禁用全局比例缩放并尊重系统文字缩放。

## 2. `SurfaceLevel` 四级层次与超椭圆几何

借鉴 `FlClash` 的表面层次体系：
- 定义 `SurfaceLevel`：`page` → `card` → `block` → `inset`，通过 `SurfaceScope` 自动向下抬升，**以明度阶梯而非繁杂 1px 描边建立层次**；
- 浮层（对话框、菜单、版本抽屉、Toast）采用 `SurfaceLevel.floatingOf` + `ElevatedSurfaceTheme`（暗色模式下保持向上抬升不跌回底色）；
- 外壳控件采用超椭圆圆角（`RoundedSuperellipseBorder`：`xs=4`, `sm=8`, `md=12`, `lg=16`, `xl=20`, `alert=28`, `full=1000`）。

## 3. 自研物理级 GLSL 液态玻璃引擎（`shaders/liquid_glass.frag`）

完全摒弃第三方截屏玻璃库，借鉴并跨四端增强 `FlClash` 的自研 GLSL 着色器架构：
- **合成期统一捕获（`LiquidGlassHost`）**：在 `ContainerLayer.addToScene` 遍历重放玻璃面板下方 `PictureLayer` 至离屏 `ui.Image` Atlas，一次捕获多面板复用、无一帧延迟、静止零重拍；
- **跨四端真折射策略**：使用 `FragmentProgram.fromAsset('shaders/liquid_glass.frag')` + `Paint()..shader`，不以 `ui.ImageFilter.isShaderFilterSupported` 封杀 Windows/Linux Skia 与 Web 端；在 Skia 端强制 `carry = false` 防止纹理链内存增长；着色器加载受限时自动无感降级为 `_frostFrom` 磨砂；
- **三档材质模式**（顶栏一键切换 + 设置页精细调参 + 高对比/减少透明度无障碍自动降级）：
  - `off`（普通工程实底）：零离屏捕获，纯 `SurfaceLevel` 质感；
  - `standard`（标准液态玻璃）：开启斜面折射与高斯磨砂，关闭色散与双层 Haze 采样；
  - `ultra`（极致物理折射）：全开超椭圆边缘折射、RGB 色散、双层 Haze、5 点背景亮度自适应增稠、暗轮廓细线与 `LiquidGlassRim` 菜单光环。
- **克制使用区域**：仅用于顶栏胶囊、多选对齐浮条、右键/下拉菜单、版本侧滑抽屉、模态对话框与全局 Toast；长表单与画布内严禁滥用。

## 4. 物理弹簧玻璃菜单与右键菜单

移植并面向桌面工程软件定制 `FlClash` 的 `MkPopupRoute` + `_RenderPopupMorph` + `MkContextMenuRegion`：
- 按钮下拉菜单沿 `SpringCurve` 从源控件胶囊形变展开，关闭时平滑收回原控件；
- 光标处右键菜单（支持桌面右键与 `Shift+F10` / `ContextMenu` 键）自动视口防溢出、展示快捷键徽标与危险项红标，关闭时通过 `LiquidGlassFade` 向锚点收缩淡出；
- 支持二级子菜单原地弹簧展开/折叠，Web 端全局屏蔽浏览器原生右键菜单（输入框与代码编辑器除外）。

约束技能：[liquid-glass-ui](../.agents/skills/liquid-glass-ui/SKILL.md) · [返回总纲](README.md)
