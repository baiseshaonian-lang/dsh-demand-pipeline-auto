# 需求流水线自动模式（dsh-demand-pipeline-auto）

让需求判定与交付协议在**任意会话**里生效——不用新开会话，不用切换预设。

## 它解决什么问题

配套的 [dsh-demand-pipeline](https://github.com/baiseshaonian-lang/dsh-demand-pipeline) 需要新开会话、选择「需求流水线 PM」预设才能用，因为预设决定了一个会话拥有哪些工具。

但很多时候你已经在某个会话里干活了，不想为了走流程重开。

这个插件换了机制：把协议写成一段**常驻 system prompt**。system prompt 每次模型请求都会重新组装，所以装完即对当前会话生效。

## 机制对比

| | dsh-demand-pipeline | dsh-demand-pipeline-auto |
|---|---|---|
| 生效范围 | 选了该 preset 的会话 | profile 内所有会话 |
| 需要新开会话 | 是 | **否** |
| 需要切换预设 | 是 | **否** |
| 角色派单工具 | 有（`spawn_*`，固定 preset） | 无，用通用 `subagent` |
| 技术负责人边界 | **硬**（无写权限、无 shell） | 软（靠协议文本约束） |
| 首轮开销 | 无 | 前缀缓存失效一次 |

两者可以同时装。装了 auto 之后，普通会话也会遵循判定与交付协议。

## 安装

```bash
git clone https://github.com/baiseshaonian-lang/dsh-demand-pipeline-auto.git
```

在 DSH 会话里执行：

```
plugin_manager install_bundle target=<克隆路径>
```

装完**立刻生效，不需要重启**——这是它和 preset 类插件的关键区别。当前会话的下一次回复就会带上协议段。

## 配置

```yaml
- id: demand-pipeline-auto
  name: 'dsh-demand-pipeline-auto'
  config:
    enabled: true      # 设 false 可整体关闭
    protocol: |        # 可选：完全覆盖内置协议文本
      ...
```

## 与 skill 的关系

插件里的协议是**常驻摘要**，完整规则在 `demand-pipeline` skill 及其 references 里。两者冲突时以 skill 为准。

建议同时装 skill，否则只看摘要也能跑，但缺少判定先例库、失败矩阵和详细模板：

```bash
git clone https://github.com/baiseshaonian-lang/dsh-demand-pipeline.git
mkdir -p ~/.dsh/skills
cp -r dsh-demand-pipeline/skill ~/.dsh/skills/demand-pipeline
```

## 已知限制

- **角色边界是软的**：本插件不提供固定角色派单工具，技术负责人"不写代码"只是文本约束。要能力层面的硬边界，请用 preset。
- 协议段每次请求约占 1200 token。
- 与其它修改 system prompt 的插件共享命名空间；本插件 section 名为 `demand-pipeline-auto:protocol`，order 89。
- 只能按 profile 开启或关闭，不支持按会话开关。
- 注入的协议会改变 system prompt 前缀，导致该会话命中不了已有 KV 缓存，首轮会慢一些。

## 版本

0.2.0 — 新增上下文旅程判定：萃取优先、动手前确认代码状态（`git status` / `git diff --stat`）、记忆与代码冲突的裁决顺序。
0.1.0 — 首个版本，注入判定协议与复杂流程步骤。

## License

MIT
