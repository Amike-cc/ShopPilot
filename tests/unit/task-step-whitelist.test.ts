import { describe, expect, it } from 'vitest'
import { TASK_STEP_TYPES } from '@shared/schemas/task'
import { DEFAULT_STEP_TIMEOUT, stepInputSchemas } from '../../apps/desktop/src/main/tasks/task-step-schemas'

/**
 * 步骤白名单的完整性闸门。
 *
 * `validateStepInput` 是第一道也是唯一一道建任务闸门：`TASK_STEP_TYPES` 里登记了类型、
 * 但 `stepInputSchemas` 忘了登记，建任务阶段就会抛「未登记的步骤类型」。
 * 这里钉两件事：**类型 ↔ 白名单一一对应**，以及默认超时不能是 0/负数/NaN。
 */

describe('步骤白名单与引擎类型一一对应', () => {
  it('每个 TASK_STEP_TYPES 都有输入 schema，且白名单里没有多余类型', () => {
    const declared = [...TASK_STEP_TYPES].sort()
    const registered = Object.keys(stepInputSchemas).sort()
    expect(registered).toEqual(declared)
  })

  it('每个类型的默认超时要么显式声明，要么走 15s 兜底（不能是 0/负数/NaN）', () => {
    for (const type of TASK_STEP_TYPES) {
      const value = DEFAULT_STEP_TIMEOUT[type] ?? 15000
      expect(Number.isFinite(value), `${type} 的默认超时不是有限数`).toBe(true)
      expect(value).toBeGreaterThanOrEqual(500)
    }
    // 滚动一屏要等 settle 检测（最多 1s）+ 页面重渲染，必须显式给值
    expect(DEFAULT_STEP_TIMEOUT.scrollNext).toBe(20000)
  })
})

describe('clickByText 的装饰图忽略选项', () => {
  const schema = stepInputSchemas.clickByText
  it('ignoreImageOverlay 是合法布尔开关（只影响真实点击的落点判定）', () => {
    expect(schema.safeParse({ text: '在线沟通', mode: 'real', ignoreImageOverlay: true }).success).toBe(true)
    expect(schema.safeParse({ text: '在线沟通', mode: 'real', ignoreImageOverlay: 'yes' }).success).toBe(false)
  })

  it('nth 只接受 round', () => {
    expect(schema.safeParse({ text: '详情', mode: 'real', nth: 'round' }).success).toBe(true)
    expect(schema.safeParse({ text: '详情', mode: 'real', nth: 'unvisited' }).success).toBe(false)
  })

  it('已移除的邀约专用字段不再被接受（strict）', () => {
    for (const key of ['skipTexts', 'skipTextsMatch', 'recordRowText', 'markSendAttempt', 'allVisitedCode']) {
      expect(schema.safeParse({ text: '详情', [key]: true }).success, key).toBe(false)
    }
  })
})

describe('scrollNext 的入参边界', () => {
  const schema = stepInputSchemas.scrollNext
  it('接受 text / selector / 空输入（锚点有默认值）', () => {
    expect(schema.safeParse({}).success).toBe(true)
    expect(schema.safeParse({ text: '在线沟通' }).success).toBe(true)
    expect(schema.safeParse({ selector: '.auxo-table-body' }).success).toBe(true)
  })

  it('拒绝拼错/多余字段（strict，避免静默失效）', () => {
    expect(schema.safeParse({ txet: '在线沟通' }).success).toBe(false)
  })
})
