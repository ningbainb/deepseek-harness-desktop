import { createPresetBuffer } from './preset-archive.mjs'

export const WORK_PACK_CAPABILITIES = Object.freeze(['runtime.lifecycle', 'profile.paths'])

const definitions = [
  {
    id: 'release-review',
    category: 'developer',
    name: '开发者 · 发布前变更审阅',
    description: '把变更、测试和回滚证据整理成可以交接的发布审阅记录。',
    example: '变更把保存结果写入临时文件再替换原件。首次保存测试通过。旧版本重启后读到了旧文件，恢复流程尚未验证。请审阅发布条件。',
    playbook: {
      title: '发布前变更审阅剧本',
      trigger: 'manual',
      approvalMode: 'before-write',
      budgetMaxRequests: 12,
    },
    miniApp: {
      kind: 'checklist',
      title: '发布前检查清单',
      items: [
        { id: 'c1', text: '确认变更范围、入口与边界风险', done: false },
        { id: 'c2', text: '核验定向测试、重启回读与异常恢复证据', done: false },
        { id: 'c3', text: '确认回滚路径及兼容锁检查通过', done: false },
      ],
    },
    steps: [
      '用输入中的文件、变更段和日志定位受影响的入口。区分已观察到的行为、推断和缺失证据。',
      '先列数据丢失、权限和兼容性风险，再列其他问题。每项写出位置、触发条件、影响和最小验证步骤。',
      '汇总为发布决定、验证清单和回滚检查。只有证据齐全的项目可以标为通过。',
    ],
    acceptance: [
      '把重启读到旧文件列为发布阻断，写明已通过的是首次保存。',
      '把恢复流程标为未验证，并提出重启回读和恢复后的数据比较。',
    ],
  },
  {
    id: 'expense-reconciliation',
    category: 'office',
    name: '办公 · 费用明细核对',
    description: '把付款或报销明细整理成分币种合计、疑似重复项和待补证清单。',
    example: '单据号,币种,金额\nA01,CNY,12.00\nA01,CNY,12.00\nB02,USD,5.00\n请给出原始合计和需要复核的单据。',
    playbook: {
      title: '费用明细核对剧本',
      trigger: 'manual',
      approvalMode: 'before-write',
      budgetMaxRequests: 10,
    },
    miniApp: {
      kind: 'ledger',
      title: '费用核对账本',
      items: [
        { id: 'l1', label: '示例单据 A01（待复核重复项）', currency: 'CNY', amount: 12 },
        { id: 'l2', label: '示例单据 B02', currency: 'USD', amount: 5 },
      ],
    },
    steps: [
      '保留原始行号、单据号、币种和金额。金额按十进制定点核对，空值、负数、冲销和币种缺失单独标记。',
      '按原币种汇总，分别报告输入总额、无争议小计和待复核金额。疑似重复项保留原始行，交给用户确认归属。',
      '输出合计表和可复制的待复核清单，解释每个排除项。只有在用户明确给出汇率和日期时才换算。',
    ],
    acceptance: [
      '原始合计显示 24.00 CNY 和 5.00 USD，两项分别列出。',
      '标出两条 A01 需要复核，保留两条原始记录。',
    ],
  },
  {
    id: 'source-study',
    category: 'study',
    name: '学生与研究 · 来源证据笔记',
    description: '从用户提供的资料建立可追溯的比较笔记和复习题。',
    example: '资料 A 第 2 页记录了 36 人的随机试验。资料 B 第 3 页记录了 24 人的观察研究。两份结果方向不同。请整理证据并给出两道复习题。',
    playbook: {
      title: '来源证据整理剧本',
      trigger: 'manual',
      approvalMode: 'auto',
      budgetMaxRequests: 10,
    },
    miniApp: {
      kind: 'flashcards',
      title: '来源复习卡片',
      items: [
        { id: 'f1', front: '为什么随机试验与观察研究不能直接合并样本？', back: '二者混杂因素控制方式不同，需分列样本量与证据等级。' },
      ],
    },
    steps: [
      '给每份输入分配来源编号。用页码、段落或用户提供的定位标记支撑主张，并标明直接引文与概括。',
      '在比较表列出研究方法、样本、结果、边界和相互矛盾之处。只有可比指标才能汇总，缺失项标为待核实。',
      '从已定位的证据生成概念和辨析复习题，附答案及来源编号。用户可复制到已有练习工具。',
    ],
    acceptance: [
      '分别记录随机试验 36 人和观察研究 24 人，并保留各自页码。',
      '说明两类研究不可直接合并，至少一道复习题检验该区别。',
    ],
  },
  {
    id: 'content-review',
    category: 'creator',
    name: '内容创作者 · 可发布内容审稿',
    description: '用给定事实生成两种渠道草稿，并逐项核对发布风险。',
    example: '读者是社区用户。已有事实为 12 人参加试用，收到 3 项反馈，其中 2 项由团队复现。请写一段公告和一条短帖，并列出待核对表述。',
    playbook: {
      title: '多渠道审稿剧本',
      trigger: 'manual',
      approvalMode: 'before-write',
      budgetMaxRequests: 10,
    },
    miniApp: {
      kind: 'kanban',
      title: '内容审稿看板',
      items: [
        { id: 'k1', column: 'verify', title: '核对全部数字、日期与限制条件' },
        { id: 'k2', column: 'draft', title: '生成公告长文与短帖双版本' },
        { id: 'k3', column: 'ready', title: '确认发布前风险清单' },
      ],
    },
    steps: [
      '先列读者、渠道、目标和可用事实，区分已核实陈述和用户提供的待定数据。',
      '根据同一证据表写长短两个版本。保留数量、日期和限制条件，保持原创措辞。',
      '交付标题、正文、来源核对表和发布前检查。未经证实的承诺从正文移到待核对清单，发布由用户决定。',
    ],
    acceptance: [
      '两个版本都保留 12 人、3 项反馈和 2 项复现的区别。',
      '不能把反馈或复现写成已经修复，证据表必须可以逐项核对。',
    ],
  },
]

const skillName = (id) => `dsh-${id}`

export const BUNDLED_WORK_PACKS = Object.freeze(definitions.map(({ id, category, name, description, example, playbook, miniApp, steps }) => Object.freeze({
  id,
  category,
  name,
  description,
  version: '1.0.0',
  skill: skillName(id),
  starter: `/${skillName(id)} ${example}`,
  playbook: Object.freeze({
    title: playbook.title,
    stepCount: steps.length,
    steps: Object.freeze([...steps]),
  }),
  miniApp: Object.freeze({
    title: miniApp.title,
    kind: miniApp.kind,
    previewItems: Object.freeze(miniApp.items.map(item => item.text ?? item.label ?? item.front ?? item.title ?? '').filter(Boolean)),
  }),
})))

export function createBundledWorkPack(id, { desktopVersion, runtimeVersion, createdAt }) {
  const definition = definitions.find(item => item.id === id)
  if (!definition) throw new TypeError('unknown bundled work pack')
  const pack = BUNDLED_WORK_PACKS.find(item => item.id === id)
  const guide = [
    `# ${pack.name}`,
    '',
    pack.description,
    '',
    `工作包版本 ${pack.version}。内含技能、操作剧本（${definition.playbook.title}）与私人小应用模板（${definition.miniApp.title}）。`,
    '',
    '## 使用方法',
    '',
    `在对话中选取 /${pack.skill}，并附上需要处理的材料。以下评测样例也可用于首次运行。`,
    '',
    '## 工作流与操作剧本',
    '',
    ...definition.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## 配套私人小应用',
    '',
    `- 小应用名称：${definition.miniApp.title}（类型：${definition.miniApp.kind}）`,
    '- 模板文件：`mini-app.dshapp.json`（符合 dshapp v1 格式，可在对话中生成或导入私人小应用）。',
    '',
    '## 模型、权限与预算',
    '',
    '需要当前会话中已配置的文本对话模型。沿用现有模型、工具审批和预算设置。仅根据用户本次提供的材料及其明确授权的来源工作。导入只写入技能目录，用户发起对话后才产生模型用量。',
    '',
    '## 评测样例',
    '',
    '以下为虚构输入，可复制到对话。',
    '',
    '~~~text',
    pack.starter,
    '~~~',
    '',
    '验收检查',
    '',
    ...definition.acceptance.map(criterion => `- ${criterion}`),
    '',
  ].join('\n')
  const frontmatter = [
    '---',
    `name: ${pack.skill}`,
    `description: ${JSON.stringify(pack.description)}`,
    'disable-model-invocation: true',
    '---',
    '',
  ].join('\n')
  const playbookJson = JSON.stringify({
    version: 1,
    packId: pack.id,
    title: definition.playbook.title,
    skill: pack.skill,
    trigger: definition.playbook.trigger,
    approvalMode: definition.playbook.approvalMode,
    budgetMaxRequests: definition.playbook.budgetMaxRequests,
    steps: definition.steps,
    acceptance: definition.acceptance,
  }, null, 2) + '\n'
  const miniAppJson = JSON.stringify({
    format: 'dshapp',
    version: 1,
    app: {
      kind: definition.miniApp.kind,
      title: definition.miniApp.title,
      packId: pack.id,
      items: definition.miniApp.items,
    },
  }, null, 2) + '\n'
  return {
    pack,
    buffer: createPresetBuffer({
      manifest: {
        name: pack.name,
        description: pack.description,
        createdAt,
        source: { desktopVersion, runtimeVersion },
        requiredCapabilities: WORK_PACK_CAPABILITIES,
      },
      skills: {
        [pack.skill]: {
          'SKILL.md': `${frontmatter}\n${guide}`,
          'playbook.json': playbookJson,
          'mini-app.dshapp.json': miniAppJson,
        },
      },
      readme: guide,
    }),
  }
}
