import assert from 'node:assert/strict'
import { apply, classifyProject } from '../index.js'

function toolRegistry(names) {
  return {
    getAll() {
      return names.map((name) => ({ name }))
    },
  }
}

function inject(config, agentDef) {
  const handlers = {}
  const ctx = {
    effect(fn) { fn(); return () => {} },
    on(name, fn) { handlers[name] = fn; return () => {} },
    logger: { warn() {} },
  }
  apply(ctx, config)

  const sections = []
  const agent = {
    session: { header: agentDef.header },
    ctx: {
      systemPrompt: {
        section(o) { sections.push(o); return () => {} },
        getSectionOrder() { return undefined },
      },
      effect(fn) { fn(); return () => {} },
      tools: agentDef.tools,
    },
  }
  handlers['agent/created']?.({ agent })
  const section = sections[0]
  const text = section ? (typeof section.text === 'function' ? section.text({}) : section.text) : ''
  return { count: sections.length, section, text }
}

const baseTools = toolRegistry(['subagent', 'spawn_tech_lead', 'interrupt_agent'])

// 1. 默认：顶层 standard 注入
{
  const r = inject({}, { header: { agentPreset: 'standard', delegationDepth: 0 }, tools: baseTools })
  assert.equal(r.count, 1)
  assert.equal(r.section.interpolate, false)
  assert.match(r.text, /派单工具：subagent、spawn_tech_lead/)
  assert.match(r.text, /可中断子 agent：是/)
  assert.match(r.text, /当前派单深度：0/)
}

// 2. 默认跳过 minimal / chat
assert.equal(inject({}, { header: { agentPreset: 'minimal' }, tools: baseTools }).count, 0)
assert.equal(inject({}, { header: { agentPreset: 'chat' }, tools: baseTools }).count, 0)

// 3. 子 agent 不注入（即便 preset 是 standard）
assert.equal(
  inject({}, { header: { agentPreset: 'standard', origin: 'subagent' }, tools: baseTools }).count,
  0,
)

// 4. skipPresets 可清空：minimal / chat 也注入
assert.equal(inject({ skipPresets: [] }, { header: { agentPreset: 'minimal' }, tools: baseTools }).count, 1)
assert.equal(inject({ skipPresets: [] }, { header: { agentPreset: 'chat' }, tools: baseTools }).count, 1)

// 5. skipPresets 可自定义
assert.equal(inject({ skipPresets: ['standard'] }, { header: { agentPreset: 'standard' }, tools: baseTools }).count, 0)

// 6. 未记录 preset 的会话仍然注入
assert.equal(inject({}, { header: {}, tools: baseTools }).count, 1)

// 7. PTC 根只列出 run_code，不武断说「无」
{
  const r = inject({}, { header: { agentPreset: 'ptc' }, tools: toolRegistry(['run_code']) })
  assert.match(r.text, /PTC 模式/)
}

// 8. 工具列表读不到时不输出「本会话能力」段
{
  const r = inject({}, { header: { agentPreset: 'standard' }, tools: undefined })
  assert.doesNotMatch(r.text, /本会话能力/)
}

// 9. 无任何派单工具时明确说走 C 单机路径
{
  const r = inject({}, { header: { agentPreset: 'standard' }, tools: toolRegistry(['read', 'bash']) })
  assert.match(r.text, /派单工具：无/)
}

// 10. 项目档位映射（用于按项目规模伸缩阈值）
assert.equal(classifyProject(0, 0), '')
assert.equal(classifyProject(5, 1), '微型')
assert.equal(classifyProject(9, 3), '微型')
assert.equal(classifyProject(25, 1), '微型')
assert.equal(classifyProject(30, 2), '小型')
assert.equal(classifyProject(49, 2), '小型')
assert.equal(classifyProject(50, 2), '中型')
assert.equal(classifyProject(199, 2), '中型')
assert.equal(classifyProject(200, 2), '大型')

console.log('all tests passed')
