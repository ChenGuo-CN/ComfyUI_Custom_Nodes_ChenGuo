# ComfyUI Custom Nodes ChenGuo

一组用于本地图像扩图、高清回拼、遮罩分块和工作流逻辑控制的 ComfyUI 自定义节点。不包含模型下载、联网请求或遥测。

## 安装

在 `ComfyUI/custom_nodes` 下克隆本仓库：

```bash
git clone https://github.com/ChenGuo-CN/ComfyUI_Custom_Nodes_ChenGuo.git
```

最终目录应为：

```text
ComfyUI/custom_nodes/ComfyUI_Custom_Nodes_ChenGuo/__init__.py
```

如果安装过旧版 `ComfyUI_ChenGuoOutpaint`，请先移除旧目录，再重启 ComfyUI。

示例工作流 `example.json` 还需要 ComfyUI-Impact-Pack、rgthree-comfy，以及工作流使用的模型和其他自定义节点。

## 节点

- `ChenGuo+自动画布比例适配与补边遮罩`：生成低分辨率扩图画布、扩展区遮罩和回拼几何信息。
- `ChenGuo+高清回拼与接缝重绘遮罩`：把扩图结果拼回高清原图；支持 `hard / soft` 回拼，并分别控制融合宽度和接缝重绘宽度。
- `ChenGuo+遮罩内部渐变融合`：只在遮罩内部生成单向羽化。
- `ChenGuo+布尔选项开关`：选项数量由多行文本的非空行数决定，支持多选多、多选一和总开关，并可按选项名称控制同名工作流分组。
- `ChenGuo+遮罩自适应分块与重叠限制`：完整覆盖手绘遮罩；小遮罩只生成一个居中区块，大遮罩按最小重叠分块，再用最近中心所有权限制有效重复重绘范围。

## 遮罩自适应分块

| 参数 | 默认值 | 说明 |
| --- | ---: | --- |
| `bbox_size` | 896 | 基础重绘区块尺寸 |
| `crop_factor` | 1.5 | Detailer 上下文范围倍数 |
| `min_overlap` | 128 | 初始分块最小重叠，用于保证完整覆盖 |
| `max_overlap` | 256 | 相邻区块有效重复重绘范围上限 |

节点先建立能够完整覆盖目标遮罩的区块，再为每个遮罩像素分配最近的覆盖区块，并将所有权区域向外扩展 `max_overlap / 2`。区块不会被强行推远，因此斜向和不规则遮罩不会产生未覆盖区域。

`max_overlap` 限制的是有效重绘 MASK 的重复范围；Detailer 使用的上下文窗口仍由 `bbox_size` 和 `crop_factor` 决定。

## 示例工作流

仓库根目录的 `example.json` 包含：

- 生图、修图和扩图互斥选择。
- AI 模型放大、直接放大和算法放大选择。
- 全图分块重绘和面部自动检测重绘。
- 两阶段扩图接缝重绘。
- 手绘遮罩自适应分块，默认最大有效重叠 256px。
- 预览、比较、缓存和保存逻辑。

模型名称、提示词和采样参数需要根据本机环境调整。

## 兼容性与限制

- 图片扩图和遮罩分块节点按单张图像设计。
- 自适应分块节点输入、输出 Impact Pack 的 `SEGS` 类型。
- 使用 ComfyUI 已包含的 PyTorch、NumPy 和 SciPy，不增加额外依赖。
- 已进行 Python 编译、节点接口、遮罩覆盖、重叠宽度和工作流连接完整性测试。
