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

注意：在 `dsh-demand-pipeline` 的 preset 会话里会同时收到 preset persona 和本协议，内容是兼容的，但会重复。介意的话可以把 `demand-pipeline` 加入 `skipPresets`。

## 安装

```bash
git clone https://github.com/baiseshaonian-lang/dsh-demand-pipeline-auto.git
```

在 DSH 会话里执行：

```
plugin_manager install_bundle target=<克隆路径>
```

装完需要**完全退出 DSH 再打开**——Host 模块要重启才会加载，和 preset 类插件一样。重启后**不需要新开会话**：已有会话的下一次回复就会带上协议段。之后改 `index.js` 也要重启一次才生效。

## 配置

```yaml
- id: demand-pipeline-auto
  name: 'dsh-demand-pipeline-auto'
  config:
    enabled: true            # 设 false 可整体关闭
    skipPresets: [minimal, chat]   # 跳过这些 preset 的顶层会话；默认就是这两个
    protocol: |              # 可选：完全覆盖内置协议文本
      ...
```

`skipPresets` 按会话记录的 `agentPreset` 判断：`minimal` 的 system prompt 被 `complete` 段接管，本协议本来就不会生效；`chat` 是纯对话 preset，注入编码协议没有意义。设成 `[]` 可对全部顶层会话注入。

## 运行时能力与项目规模检测

注入文本末尾会附带 `§7 本会话能力与项目规模`，由插件用代码读取：

- 当前 agent 实际可见的工具（`ctx.tools.getAll`）与 `SessionHeader.delegationDepth`
- 会话 cwd 的源文件数与模块数（`src` / `packages` / `modules` 下的顶层目录），映射为项目档位（微型 / 小型 / 中型 / 大型）

```
- 派单工具：subagent、spawn_tech_lead
- 可中断子 agent：是
- 当前派单深度：0
- 项目规模（自动统计）：约 42 个源文件、3 个模块 → 档位：小型
```

模型据此选执行路径（A 完整 / B 只能派一层 / C 单机）和**按项目档位伸缩的判定阈值**，不用靠试探。读不到工具列表或项目规模时自动省略对应行。PTC 根只列出 `run_code`，此时会标注「PTC 模式」而不是武断说没有派单工具。扫描上限 4000 个条目，超限会标「扫描已截断」。

## 与 skill 的关系

插件里的协议是**常驻摘要**，完整规则在 `demand-pipeline` skill 及其 references 里。两者冲突时以 skill 为准。

建议同时装 skill，否则只看摘要也能跑，但缺少判定先例库、失败矩阵和详细模板：

```bash
git clone https://github.com/baiseshaonian-lang/dsh-demand-pipeline.git
mkdir -p ~/.dsh/skills/demand-pipeline
cp -R dsh-demand-pipeline/skill/. ~/.dsh/skills/demand-pipeline/
```

## 已知限制

- **角色边界是软的**：本插件不提供固定角色派单工具，技术负责人"不写代码"只是文本约束。要能力层面的硬边界，请用 preset。
- **只注入顶层会话**：子 agent（SessionHeader.origin 为 `subagent`）不会收到这份协议，避免与它们的角色指令冲突；探测失败时靠协议文本开头的自排除语句兜底。
- **Minimal preset 不生效**：它声明了 `complete: true` 的 persona 段，会排除其它 system prompt 段，包括本协议。
- 协议段每次请求约占 1800 token。
- 与其它修改 system prompt 的插件共享命名空间；本插件 section 名为 `demand-pipeline-auto:protocol`，order 89。
- 只能按 profile 开启或关闭，不支持按会话开关。
- 注入的协议会改变 system prompt 前缀，导致该会话命中不了已有 KV 缓存，首轮会慢一些。
- 需要 DSH `^0.3.0-rc.2`（`engines.dsh`）；低于该版本会被拒绝加载。
- 自定义 `protocol` 文本按字面量处理（注册时 `interpolate: false`），`{{...}}` 不会被当作变量解析。

## 版本

0.6.0 — 运行时检测新增项目规模：扫描会话 cwd 的源文件与模块数，映射为微型/小型/中型/大型档位并注入，判定阈值按档位伸缩。
0.5.0 — 注入文本末尾附加运行时能力检测（可用派单工具 / 可中断 / 当前派单深度，由代码读取 `ctx.tools` 与 `SessionHeader.delegationDepth`）；新增 `test/inject.test.mjs` 回归测试（`npm test`）。
0.4.0 — 新增 `skipPresets`（默认跳过 minimal / chat 的顶层会话）；协议段补 STATE.md 恢复指引；修正 README 中「装完立刻生效」的错误说法。
0.3.0 — 适配 DSH 0.3.0-rc.2（声明 `engines.dsh`）；只向顶层会话注入、子 agent 自排除；协议注册加 `interpolate: false`；新增开工自检与四条降级路径、两段式判定与纯机械替换例外、三路 diff 取证。
0.2.0 — 新增上下文旅程判定：萃取优先、动手前确认代码状态（`git status` / `git diff --stat`）、记忆与代码冲突的裁决顺序。
0.1.0 — 首个版本，注入判定协议与复杂流程步骤。

## License

MIT
