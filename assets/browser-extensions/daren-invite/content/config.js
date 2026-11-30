// 抖店达人邀约助手 - 配置(选择器校准点)
// 页面结构变化时,优先调整本文件
window.DY = window.DY || {};

// 平台判定:抖音(巨量百应) / 快手(好物联盟)
const DY_PLATFORM = (/kwaixiaodian/.test(location.hostname) ? 'kuaishou' : 'douyin');

// 抖音平台配置(巨量百应达人广场)
const DY_DOUYIN = {
  listApiPattern: /square_pc_api\/square\/search_feed_author/,
  debugApiPattern: /square_pc_api\/|\/connection\/pc\/im\//,
  sel: {
    rowCheckbox: 'input[type="checkbox"]',
    inviteTextarea: 'textarea.auxo-input',
    contactInput: 'input.auxo-input',
    primaryBtn: 'button.auxo-btn-primary'
  },
  text: {
    batchInviteBtn: '批量邀约带货',
    cancelBtn: '取消',
    sendBtn: '确认发送',
    textareaPlaceholderPrefix: '建议从品牌'
  }
};

// 快手平台配置(好物联盟达人广场)
const DY_KUAISHOU = {
  listApiPattern: /\/distribute\/pc\/seller\/promoter\/list/,
  debugApiPattern: /\/gateway\/distribute\/|\/distribute\/pc\//,
  sel: {
    rowCheckbox: 'input[type="checkbox"].kwaishop-cps-daren-match-pc-checkbox-input',
    inviteTextarea: 'textarea.kwaishop-cps-daren-match-pc-input',
    contactInput: 'input.auxo-input',
    primaryBtn: 'button',
    descMaxLen: 500
  },
  text: {
    batchInviteBtn: '批量邀约',
    cancelBtn: '取消',
    sendBtn: '发送邀请',
    nextPageBtn: '下一页'
  }
};

const DY_ACTIVE = DY_PLATFORM === 'kuaishou' ? DY_KUAISHOU : DY_DOUYIN;

DY.config = Object.assign({
  platform: DY_PLATFORM
}, DY_ACTIVE, {
  // 抖音专属:页面原生筛选选项(快手不使用)
  native: {
    categories: ['全部', '玩具乐器', '服饰内衣', '个护家清', '智能家居', '生鲜', '美妆', '母婴宠物', '鲜花园艺', '本地生活', '食品饮料', '3C数码家电', '图书教育', '鞋靴箱包', '虚拟充值', '运动户外', '钟表配饰', '珠宝文玩', '医疗健康', '酒类', '滋补保健', '原料包装', '餐饮外卖'],
    types: ['全部达人', '视频达人', '直播达人', '图文达人', '橱窗达人'],
    maxLevel: 7
  },

  defaults: {
    minIntervalMs: 5000,      // 两批之间最小间隔
    maxIntervalMs: 10000,     // 两批之间最大间隔
    dailyLimit: 300,          // 每日发送上限(安全起步值)
    rowsPerBatch: 15,         // 每批勾选的达人数(弹窗一次发送)
    restEveryBatches: 5,      // 每 N 批后长休息
    restSeconds: 30,          // 长休息秒数
    scrollWaitMs: 1500,       // 每次滚动/翻页后等待加载
    scrollTimeoutMs: 20000,   // 滚动加载超时
    dialogWaitMs: 8000,       // 等待邀约弹窗出现
    sendWaitMs: 20000,        // 等待发送完成
    pollMs: 400,              // 轮询间隔
    ksSendMode: 'batch',      // 快手发送方式:batch=批量邀约抽屉 | single=逐个快捷邀约
    ksProductMode: 'first',   // 快手发送商品:first=自动选第一个 | all=全选商品 | ids=指定商品ID
    ksProductIds: '',         // 快手指定推广商品ID(逗号/空格分隔,ksProductMode=ids 时生效)
    dyProductMode: 'default', // 抖音发送商品:default=平台推荐 | all=全选可加商品 | names=指定商品名称
    dyProductNames: '',       // 抖音指定商品名称(逗号分隔,支持部分匹配,dyProductMode=names 时生效)
    imAutoReply: false,       // IM自动回复总开关
    imDryRun: true,           // IM自动回复演练模式(仅记录不发送)
    imLevelReplies: {},       // 各等级回复词:{ '0': '...', ..., '7': '...' }
    imUnknownReply: '',       // 等级未知时的兜底回复词(留空=跳过)
    imProducts: [],           // IM商品发送列表:[{n:名称, p:价格, c:佣金%, l:链接}]
    imProductIds: '',         // IM自动发送商品ID列表(一行一个)
    imAutoSendOnReply: false, // 回复达人后自动发送上述商品卡
    // ---- 风控:拟人化节奏(所有自动操作共用) ----
    humanize: true,           // 启用拟人化节奏(随机间隔+偶发停顿)
    humanMinMs: 250,          // 单次操作间隔下限
    humanMaxMs: 800,          // 单次操作间隔上限
    humanPauseEvery: 8,       // 每 N 次操作随机停顿一次(0=不停顿)
    humanPauseMinMs: 2000,    // 停顿下限
    humanPauseMaxMs: 6000,    // 停顿上限
    imReplyMinMs: 4000,       // IM自动回复前等待下限
    imReplyMaxMs: 10000,      // IM自动回复前等待上限
    prodGapMinMs: 3000,       // IM商品自动发送间隔下限
    prodGapMaxMs: 8000,       // IM商品自动发送间隔上限
    minFans: '',              // 粉丝数下限(空=不限,两平台通用)
    maxFans: ''               // 粉丝数上限(空=不限,两平台通用)
  }
});
