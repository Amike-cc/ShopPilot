import type { AgentChatMode } from '@shared/schemas/agent'

export interface AssistantStarter {
  label: string
  prompt: string
  detail: string
}

export interface AssistantModeOption {
  key: AgentChatMode
  label: string
  hint: string
  placeholder: string
  starters: AssistantStarter[]
}

/**
 * AI 电商助手的场景入口。
 *
 * 场景只影响**提示词与回答结构**，不改变能力边界：助手以文字建议为主；
 * 唯一的本地能力是「只读全店体检」（读本机数据库，不打开页面、不写平台数据）。
 */
export const ASSISTANT_MODES: readonly AssistantModeOption[] = [
  {
    key: 'general',
    label: '通用咨询',
    hint: '自由讨论运营问题，给出可执行建议',
    placeholder: '例如：帮我梳理一下本周店铺运营该先做什么…',
    starters: [
      {
        label: '本周行动清单',
        detail: '把混乱的问题排成优先级',
        prompt: '我是一家抖店女装商家，最近事情很多但不知道先做哪件。请帮我把「商品、内容、客服、投放」四类工作排一个本周行动清单，并说明每项的完成标准。'
      },
      {
        label: '新手店铺起步',
        detail: '从 0 到 1 的最小闭环',
        prompt: '我刚开一家微信小店，预算有限、只有 1 个人运营。请给我一个从 0 到 1 的最小可行运营闭环，按周拆解，并指出最容易踩的坑。'
      }
    ]
  },
  {
    key: 'diagnosis',
    label: '经营诊断',
    hint: '流量、转化、客单价、复购逐项排查',
    placeholder: '例如：最近转化率从 2.1% 掉到 1.4%，帮我排查…',
    starters: [
      {
        label: '全店体检',
        detail: '只读本机数据，给出带证据的清单',
        prompt: '帮我做一次全店体检，按影响排序列出每个店的待处理问题和 7 日行动。'
      },
      {
        label: '转化下滑排查',
        detail: '按影响排序的排查清单',
        prompt: '我的店铺最近 7 天转化率从 2.1% 降到 1.4%，流量和客单价基本没变。请按「现象→可能原因→排查顺序→建议动作」帮我诊断，最多 5 组。'
      },
      {
        label: '有流量不出单',
        detail: '从人群、价格、页面上找原因',
        prompt: '店铺每天有稳定访客，但几乎不出单。请给我一套排查顺序，说明每一步看什么数据、在哪个后台页面看、判断标准是什么。'
      }
    ]
  },
  {
    key: 'listing',
    label: '商品文案',
    hint: '标题、卖点、搜索词与违禁词提醒',
    placeholder: '例如：帮我给一款防晒衫写标题和卖点…',
    starters: [
      {
        label: '写标题与卖点',
        detail: '3 个标题 + 5 条卖点',
        prompt: '帮我为一款「冰丝防晒衫」写商品标题和卖点。目标人群是 25–35 岁通勤女性，客单价 79 元，卖点是轻薄、凉感、不闷汗。请给 3 个标题、5 条卖点和 10 个搜索词。'
      },
      {
        label: '详情页优化',
        detail: '按用户决策顺序重排',
        prompt: '我的商品详情页跳出率很高。请按用户决策顺序，告诉我详情页应该先讲什么、后讲什么，并给出一版模块结构建议。'
      }
    ]
  },
  {
    key: 'service',
    label: '客服话术',
    hint: '催发货、差评、售后等高频场景',
    placeholder: '例如：买家催发货，帮我写 3 版回复…',
    starters: [
      {
        label: '催发货安抚',
        detail: '共情 / 解释 / 补偿三版',
        prompt: '买家催发货，但仓库要到明天才能发出。帮我写 3 版客服回复：共情安抚、解释原因、给出补偿或下一步。语气专业、不卑不亢。'
      },
      {
        label: '差评挽回',
        detail: '先处理情绪再给方案',
        prompt: '买家因为尺码不合适给了差评，情绪比较大。请帮我写一段回复，既解释清楚，又给出可执行的解决方案，避免过度承诺。'
      }
    ]
  },
  {
    key: 'campaign',
    label: '活动策划',
    hint: '目标、机制、货盘、节奏、预算、风险',
    placeholder: '例如：新品冷启动，预算 3000，怎么做 7 天活动…',
    starters: [
      {
        label: '新品冷启动',
        detail: '7 天活动框架',
        prompt: '新品冷启动，预算 3000 元，想在抖店做一波 7 天活动。请按目标、机制、货盘、节奏、预算、风险六部分给我一个可落地的方案。'
      },
      {
        label: '大促蓄水',
        detail: '活动前中后的节奏',
        prompt: '下一次平台大促还有 3 周，我想做蓄水。请给我一份活动前、中、后的节奏表，并说明每个阶段重点看哪些指标。'
      }
    ]
  },
  {
    key: 'data',
    label: '数据分析',
    hint: '先定口径，再给分析框架',
    placeholder: '例如：分析最近 30 天经营情况，需要哪些数据…',
    starters: [
      {
        label: '30 天经营分析',
        detail: '先列数据与口径',
        prompt: '我想分析店铺最近 30 天的经营情况。请先告诉我需要准备哪些数据、时间口径和对比基准，再给一个分析框架。不要编造数字。'
      },
      {
        label: '指标口径解释',
        detail: '把指标和动作连起来',
        prompt: '请解释电商经营里「访客数、转化率、客单价、复购率」之间的关系，并说明每个指标变差时应该优先检查什么。'
      }
    ]
  }
] as const

export function assistantModeOption(mode: AgentChatMode): AssistantModeOption {
  return ASSISTANT_MODES.find(item => item.key === mode) || ASSISTANT_MODES[0]
}

export function assistantModeStarterPrompts(mode: AgentChatMode): AssistantStarter[] {
  return [...assistantModeOption(mode).starters]
}
