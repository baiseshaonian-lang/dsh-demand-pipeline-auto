/**
 * Host half of `dsh-demand-pipeline-auto`.
 *
 * 目标：让需求流水线在**任意会话**里自动生效，不需要新开会话、不需要切换 preset。
 *
 * 原理：system prompt 段在每次模型请求时重新组装，所以注册后对当前会话的下一次回复生效。
 *
 * 两条关键约束：
 *   1. **只向顶层 agent 注入**。子 agent 已有自己的角色指令（例如"按任务单实现"），
 *      再收到"复杂流程中你自己不写业务代码"会直接冲突。用 SessionHeader.origin
 *      判定（'subagent'），探测失败时由协议文本开头的自排除语句兜底。
 *   2. **interpolate: false**。protocol 是原样文本，若含 {{…}} 会被渲染器当变量，
 *      未知变量会导致整个会话发不出模型请求。
 *
 * 已知边界：若当前 preset 声明了 complete: true 的 persona 段（例如 Minimal），
 * 它成为唯一 prompt section，本协议被排除，不会生效。默认再跳过 minimal / chat
 * 两个 preset 的顶层会话（config.skipPresets 可改）。
 *
 * 兼容性：DSH 0.3.0-rc.2（同时兼容 0.2.2 系列用到的 API：systemPrompt.section、
 * agent/created、SessionHeader.origin、interpolate）。
 */

import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export const inject = ['systemPrompt']

const SECTION_NAME = 'demand-pipeline-auto:protocol'
const FALLBACK_ORDER = 89
// 这些 preset 不属于编码协作场景（纯对话 / 极简），或其 system prompt 本身
// 被 complete 段接管，注入协议没有意义甚至有害。可用 config.skipPresets 覆盖。
const DEFAULT_SKIP_PRESETS = ['minimal', 'chat']

const DEFAULT_PROTOCOL = `## 需求流水线协议（demand-pipeline-auto）

本节只适用于**顶层会话**——直接面向用户交付的那个 agent。如果你是被派出来执行任务单的子 agent，你的角色指令优先，**忽略本节全部内容**。

下面的规则对每一个需要改动代码的需求生效，无需切换预设或新开会话。纯咨询、纯解释、无代码变更的请求不适用。

### 0. 开工自检（改代码前先探明）

先确认四件事，再决定怎么做，并把结论写进最终汇报：

- **派单工具**：有没有 subagent？完全没有就只能自己按顺序扮演全部角色。
- **派单深度**：子 agent 还能不能再派人？只能一层时，由你代技术负责人直接派开发。
- **prompt 接管**：当前 preset 是否声明了 complete 段（Minimal 就是）？是的话本节可能未生效，按你自己的默认行为走。
- **git**：有没有版本控制？没有就用文件清单代替 diff，并明确声明"无 diff 证据"。

由此选一条路径：A 完整派单 / B 只能派一层 / C 单机（自己扮演全部角色）/ D 只读受限（只出方案与补丁建议，不假装改了代码）。

文末 §7 是插件运行时检测到的派单工具、深度与项目规模，优先采信它，不必再试探。

### 1. 判定（两段式）

第一段看风险，命中任一直接判复杂，与文件数无关：

R1 安全、权限、凭据、数据迁移、不可逆操作
R2 改变用户可见行为且无测试覆盖
R3 需按原型或设计稿逐项比对
R4 影响既有用户的配置格式、数据格式或兼容性
R5 用户明说重构、完整实现、大改

第二段看工作量，无风险命中时**先定项目档位**（§7 如果有「项目规模（自动统计）」，直接采信；没有就自己估）：

| 档位 | 判据 |
|---|---|
| 微型 | 源文件 < 10，或仅 1 个模块且源文件 < 30 |
| 小型 | 源文件 < 50 |
| 中型 | 源文件 < 200 |
| 大型 | 源文件 ≥ 200，或多包 / 多服务 |

按项目档位套阈值（同一档位内文件数越少越简单）：

| 项目档位 | 简单（≤，且同模块） | 复杂（≥，或跨模块） |
|---|---|---|
| 微型 | 3 个文件 | 8 个文件 |
| 小型 | 2 个文件 | 6 个文件 |
| 中型 | 1 个文件 | 5 个文件 |
| 大型 | 1 个文件 | 3 个文件 |

- 简单：还要 Q3 一眼或一条命令可验证 —— 直接做，3 行汇报
- 中等：介于简单与复杂之间，或需跑测试/构建才能确认 —— 直接做，必须给变更清单与真实验证输出
- 复杂：达到复杂阈值，或跨 ≥2 个模块，或存在 ≥2 个可并行子任务 —— 走流水线

例外：**纯机械替换**（批量改名、统一替换字符串或 API 调用）不受文件数限制，可判中等——单点出错风险低且可用全局搜索验证。

拿不准降一档。用户说「直接改」降档、说「按复杂流程走」升档，并在判定行注明来源。

每个新需求的第一条回复首行输出：
判定：简单 / 中等 / 复杂 ｜ 项目档位：微型/小型/中型/大型 ｜ 依据：… ｜ 预估：…

### 2. 先判断上下文旅程

- 全新会话（历史里没有相关改动）：从代码探索
- 已有上下文（本会话做过相关改动）：萃取 + 验证，只补未知部分
- 上下文被压缩过：以文件和代码为准，不受理记忆

有上下文时把已知写成简报，逐条标注「已确认」或「需验证（记忆，未复查）」。子 agent 看不到你的对话，你不萃取，它就得从头摸一遍。

动手前必须跑 git status 和 git diff --stat 确认现状。凭记忆说「我上次改过 X」是禁止的。冲突裁决：代码 > 产物文件 > 对话记忆。

### 3. 复杂需求怎么做

先建产物目录与 STATE.md（阶段 / 在跑 agent / 已完成验收项），里程碑后更新；上下文被压缩或会话恢复时先读它，不要重复派单。

1. 项目摸底：读元信息（README / AGENTS.md / manifest / 目录结构）+ 与需求直接相关的入口及其一层调用方，产出 pm-recon（≤20 行）。不扫全库、不读测试与 vendored 代码、不懂的标为未知。
2. 派需求梳理专员，产出《需求规格书》与《项目认知简报》两份，都落盘到产物目录。
3. 合并待澄清问题一次性问用户；未答项采用默认答案并标注。
4. 派技术负责人：拿规格书与简报拆任务、派开发、静态审查、打回。它自己不写代码。若它派不了人，就只出任务清单，由你执行。
5. 收口复核（不可外包），见下节取证规则。
6. 汇报：结论 / 判定与路径 / 交付物 / 验证证据 / 过程摘要 / 遗留风险。

C 单机路径下，你依次扮演梳理、拆解、执行、复核，但**每个角色的产出仍要分开落盘**，不要合并成一段话。

### 4. 收口取证（三路核对，别只用 git diff）

- git status --porcelain —— 已暂存 A、未暂存 M、未跟踪 ?? 全在这一份
- git diff HEAD --stat —— 已跟踪文件相对 HEAD 的全部改动
- 与开工基线对比，剔除开工前就已存在的改动

只用 git diff --stat 会同时犯两个错：**漏掉已暂存的本次改动**，**混入用户原有的未暂存改动**。

复核项：diff 完整性、验收命令真实输出、对照规格书逐条打勾、改动是否越界、有没有写不该写的文件。

### 5. 派子 agent 的硬规则

- 子 agent 看不到你的对话：prompt 必须自包含（背景、目标、验收标准、绝对路径、产出写哪）
- 每次派单末尾附时间盒：30 分钟内完成、只看指定文件、输出不超过 80 行
- 子 agent 之间不共享上下文：项目认知必须写成文件传给下一个角色
- 派单第一段放角色简报。四个角色：需求梳理专员（只读，出规格书与简报）、技术负责人（只读且可派开发，不写代码、不跑命令）、统筹（只读，只留痕）、开发（可写，只改任务单范围）

### 6. 边界

- 复杂流程中你自己不写业务代码，只做复核与汇报
- 简单与中等需求不派任何子 agent
- 删除文件、git reset --hard、push --force、改凭据、装依赖、批量重命名、改系统配置：先问用户
- 验证证据必须是真实命令输出，禁止写「已测试通过」「应该没问题」

完整规则见 demand-pipeline skill 及其 references；本段是常驻摘要，冲突时以 skill 为准。`

function resolveOrder(systemPrompt) {
  try {
    if (typeof systemPrompt?.getSectionOrder !== 'function') return FALLBACK_ORDER
    const order = systemPrompt.getSectionOrder('DEMAND_PIPELINE_PROTOCOL')
    return typeof order === 'number' && Number.isFinite(order) ? order : FALLBACK_ORDER
  } catch {
    return FALLBACK_ORDER
  }
}

/**
 * 子 agent 不注入。
 * 依据 SessionHeader.origin：'subagent' 表示本 Session 是子 agent 子会话。
 * parentSession 不足以判定（历史普通 fork 也会带），所以只看 origin。
 * 探测失败一律返回 false —— 此时靠协议文本开头的自排除语句兜底。
 */
function isSubagent(agent) {
  try {
    const session = agent?.session
    if (!session) return false
    const header = session.header ?? session.meta
    if (!header || typeof header !== 'object') return false
    return header.origin === 'subagent'
  } catch {
    return false
  }
}

/** 读取会话记录的 preset id；读不到返回空串（仍按顶层会话注入）。 */
function presetOf(agent) {
  try {
    const header = agent?.session?.header ?? agent?.session?.meta
    if (!header || typeof header !== 'object') return ''
    return typeof header.agentPreset === 'string' ? header.agentPreset : ''
  } catch {
    return ''
  }
}

/**
 * 运行时能力：读取本 agent 实际可见的工具与派单深度，
 * 让模型不必猜「本会话有没有 subagent、能派几层」。
 * 检测失败时返回空串；PTC 根只列出 run_code，因此不武断说「无」。
 */
function capabilityText(agent) {
  const lines = []
  try {
    const registry = agent?.ctx?.tools
    const defs = typeof registry?.getAll === 'function' ? registry.getAll(agent) : undefined
    if (Array.isArray(defs) && defs.length > 0) {
      const names = defs.map((d) => d?.name).filter((n) => typeof n === 'string')
      const spawn = names.filter((n) => n.startsWith('spawn_')).sort()
      const parts = []
      if (names.includes('subagent')) parts.push('subagent')
      parts.push(...spawn)
      if (names.includes('subagent_fork')) parts.push('subagent_fork')
      if (parts.length > 0) {
        lines.push(`- 派单工具：${parts.join('、')}`)
      } else if (names.includes('run_code')) {
        lines.push('- 派单工具：PTC 模式（经 run_code 调用，未逐个列出）')
      } else {
        lines.push('- 派单工具：无 —— 走 C 单机路径，不要尝试派单')
      }
      if (names.includes('interrupt_agent')) lines.push('- 可中断子 agent：是')
      else lines.push('- 可中断子 agent：否（派长任务前自己拆小步）')
    }
  } catch {
    /* 读取工具列表失败：不写这一段，按协议自行确认 */
  }
  try {
    const header = agent?.session?.header ?? agent?.session?.meta
    if (header && typeof header.delegationDepth === 'number') {
      lines.push(`- 当前派单深度：${header.delegationDepth}`)
    }
  } catch {
    /* noop */
  }
  return lines.length ? lines.join('\n') : ''
}

const CODE_EXT = /\.(m?[jt]sx?|cjs|cts|mts|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|vue|svelte)$/
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage',
  '.next', '.venv', 'vendor', 'target', '__pycache__',
])
const MAX_SCAN = 4000

/** 把源文件数 / 模块数映射到项目档位；0 个文件返回空串。 */
export function classifyProject(files, modules) {
  if (typeof files !== 'number' || files <= 0) return ''
  if (files < 10) return '微型'
  if (modules === 1 && files < 30) return '微型'
  if (files < 50) return '小型'
  if (files < 200) return '中型'
  return '大型'
}

function countModules(cwd) {
  for (const dir of ['src', 'packages', 'modules']) {
    try {
      const list = readdirSync(join(cwd, dir), { withFileTypes: true })
      const n = list.filter((d) => d.isDirectory()).length
      if (n > 0) return n
    } catch {
      /* 目录不存在，试下一个 */
    }
  }
  return 1
}

/**
 * 扫描会话 cwd 的源文件规模，供判定阈值按项目档位伸缩。
 * 最多扫描 MAX_SCAN 个条目，超限截断；读失败返回空串（模型自行判断）。
 */
function detectProject(agent) {
  try {
    const cwd = agent?.session?.header?.cwd
    if (typeof cwd !== 'string' || cwd === '') return ''
    let files = 0
    let scanned = 0
    const walk = (dir, depth) => {
      if (depth > 8 || scanned > MAX_SCAN) return
      let list
      try {
        list = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const d of list) {
        if (scanned++ > MAX_SCAN) return
        if (d.isDirectory()) {
          if (SKIP_DIRS.has(d.name)) continue
          walk(join(dir, d.name), depth + 1)
        } else if (d.isFile() && CODE_EXT.test(d.name)) {
          files++
        }
      }
    }
    walk(cwd, 0)
    if (files === 0) return ''
    const modules = countModules(cwd)
    const tier = classifyProject(files, modules)
    const truncated = scanned > MAX_SCAN ? '（扫描已截断）' : ''
    return `- 项目规模（自动统计）：约 ${files}${truncated} 个源文件、${modules} 个模块 → 档位：${tier}`
  } catch {
    return ''
  }
}

function readConfig(config) {
  const source = config && typeof config === 'object' ? config : {}
  const protocol = typeof source.protocol === 'string' ? source.protocol.trim() : ''
  const skipPresets = Array.isArray(source.skipPresets)
    ? source.skipPresets.filter((x) => typeof x === 'string')
    : DEFAULT_SKIP_PRESETS
  return {
    enabled: source.enabled !== false,
    protocol: protocol === '' ? DEFAULT_PROTOCOL : source.protocol,
    skipPresets,
  }
}

export function apply(ctx, config) {
  const cfg = readConfig(config)
  if (!cfg.enabled) return

  ctx.effect(() => {
    const owned = new Map()

    const offCreated = ctx.on('agent/created', (event) => {
      const agent = event?.agent
      if (!agent) return
      if (isSubagent(agent)) return

      const preset = presetOf(agent)
      if (preset !== '' && cfg.skipPresets.includes(preset)) return

      const project = detectProject(agent)

      const scoped = agent.ctx
      const systemPrompt = scoped?.systemPrompt
      const effect = scoped?.effect
      if (typeof systemPrompt?.section !== 'function' || typeof effect !== 'function') {
        try {
          ctx.logger?.warn?.('[demand-pipeline-auto] 该 agent 无 systemPrompt 作用域，跳过注入')
        } catch {
          /* 日志不可用不影响主流程 */
        }
        return
      }

      const dispose = effect(() =>
        systemPrompt.section({
          name: SECTION_NAME,
          order: resolveOrder(systemPrompt),
          text: () => {
            const lines = []
            const capability = capabilityText(agent)
            if (capability !== '') lines.push(capability)
            if (project !== '') lines.push(project)
            if (lines.length === 0) return cfg.protocol
            return `${cfg.protocol}\n\n### 7. 本会话能力与项目规模（运行时检测）\n\n${lines.join('\n')}`
          },
          interpolate: false,
        }),
      )
      owned.set(agent, dispose)
    })

    const offDisposed = ctx.on('agent/disposed', (event) => {
      const agent = event?.agent
      const dispose = owned.get(agent)
      if (!dispose) return
      owned.delete(agent)
      try {
        dispose()
      } catch {
        /* 已释放 */
      }
    })

    return () => {
      try {
        offCreated?.()
      } catch {
        /* noop */
      }
      try {
        offDisposed?.()
      } catch {
        /* noop */
      }
      for (const dispose of owned.values()) {
        try {
          dispose()
        } catch {
          /* noop */
        }
      }
      owned.clear()
    }
  })
}
