import { test, expect, type Page, type Route } from 'playwright/test';

/**
 * 医前记核心链路 E2E：
 *   上传报告 → 普通项自动导入 → 异常项确认/修正 → 生成带来源摘要 → 匿名分享 → 撤销链接
 *
 * 全部外部请求（DashScope 兼容端点、/api/share-summary）均由 page.route mock，不打真实网络。
 */

const PATIENT_ID = 'p_test';
/** 12 位短链 token（^[A-Za-z0-9_-]{12}$） */
const SHARE_TOKEN = 'testtoken12_';

/** 与今天相差天数 → ISO 日期（YYYY-MM-DD） */
function isoDate(daysAgo = 0): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

/* ─── mock 数据 ─── */

function ocrResultPayload() {
  return {
    documentType: 'blood',
    title: '血常规检查报告',
    hospital: '测试医院',
    examinedAt: isoDate(0),
    rawText: [
      '血常规检查报告',
      '白细胞 5.3 10^9/L 3.5-9.5',
      '血红蛋白 130 g/L 115-150',
      '血小板 400 10^9/L 125-350 ↑',
    ].join('\n'),
    items: [
      {
        name: '白细胞',
        value: '5.3',
        unit: '10^9/L',
        reference: '3.5-9.5',
        abnormal: 'normal',
        sourceText: '白细胞 5.3 10^9/L 3.5-9.5',
      },
      {
        name: '血红蛋白',
        value: '130',
        unit: 'g/L',
        reference: '115-150',
        abnormal: 'normal',
        sourceText: '血红蛋白 130 g/L 115-150',
      },
      {
        name: '血小板',
        value: '400',
        unit: '10^9/L',
        reference: '125-350',
        abnormal: 'high',
        sourceText: '血小板 400 10^9/L 125-350 ↑',
      },
    ],
  };
}

/** OpenAI 兼容的 chat/completions 响应包装 */
function chatCompletion(content: string) {
  return {
    id: 'chatcmpl-e2e',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'e2e-mock',
    choices: [
      { index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

/**
 * 摘要 mock：从 user prompt 的事实清单里提取真实存在的 factId 来引用，
 * 其中报告项 ID 是上传时生成的 uid，只能从 prompt 里读。
 */
function summaryCompletionFromPrompt(prompt: string): string {
  const factIds = [...prompt.matchAll(/fact:[\w:-]+/g)].map((m) => m[0]);
  const has = (id: string) => factIds.includes(id);
  const pltLine = prompt.split('\n').find((l) => l.includes('血小板'));
  const pltFactId = pltLine?.match(/fact:[\w:-]+/)?.[0];
  const statsId = has('fact:vital-stats:bp') ? 'fact:vital-stats:bp' : factIds[0];
  const patientId = has(`fact:patient:${PATIENT_ID}`) ? `fact:patient:${PATIENT_ID}` : factIds[0];
  const reportRef = pltFactId ?? statsId;

  return JSON.stringify({
    claims: [
      {
        section: 'chiefComplaint',
        text: '高血压患者随访，携带近期血压居家监测记录与血常规报告就诊。',
        factIds: [patientId],
        sourceIds: [],
      },
      {
        section: 'vitalsTrend',
        text: '近 14 天血压共记录 3 次，收缩压均值约 128 mmHg，整体平稳。',
        factIds: [statsId],
        sourceIds: ['src-csh-2024'],
      },
      {
        section: 'reportHighlights',
        text: '血常规报告显示血小板计数偏高（380，参考 125-350），已在应用内修正并核对。',
        factIds: [reportRef],
        sourceIds: [],
      },
      {
        section: 'focusPoints',
        text: '请医生结合原报告参考范围核对血小板偏高情况。',
        factIds: [reportRef],
        sourceIds: ['src-cds-2024'],
      },
    ],
  });
}

/* ─── 路由 mock ─── */

interface ShareMockState {
  store: Map<string, Record<string, unknown>>;
  lastPostBody: Record<string, unknown> | null;
  deleteCalled: boolean;
}

async function mockAiEndpoint(page: Page) {
  await page.route('**/compatible-mode/v1/chat/completions', async (route: Route) => {
    const body = route.request().postDataJSON() as {
      messages?: { role: string; content: unknown }[];
    };
    const isOcr = body.messages?.some(
      (m) =>
        Array.isArray(m.content) &&
        (m.content as { type?: string }[]).some((c) => c?.type === 'image_url'),
    );
    if (isOcr) {
      return route.fulfill({ json: chatCompletion(JSON.stringify(ocrResultPayload())) });
    }
    const userMsg = body.messages?.find((m) => m.role === 'user');
    const prompt = typeof userMsg?.content === 'string' ? userMsg.content : '';
    return route.fulfill({ json: chatCompletion(summaryCompletionFromPrompt(prompt)) });
  });
}

async function mockShareApi(page: Page): Promise<ShareMockState> {
  const state: ShareMockState = { store: new Map(), lastPostBody: null, deleteCalled: false };
  await page.route('**/api/share-summary**', async (route: Route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());
    const token = url.searchParams.get('token') ?? '';

    if (method === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>;
      state.lastPostBody = body;
      const expiresAt = Date.now() + 24 * 3600 * 1000;
      state.store.set(SHARE_TOKEN, { ...body, createdAt: Date.now(), expiresAt });
      return route.fulfill({ json: { token: SHARE_TOKEN, expiresAt } });
    }
    if (method === 'GET') {
      const record = state.store.get(token);
      if (!record) {
        return route.fulfill({ status: 404, json: { error: '分享不存在或已被删除' } });
      }
      return route.fulfill({ json: record });
    }
    if (method === 'DELETE') {
      state.deleteCalled = true;
      state.store.delete(token);
      return route.fulfill({ json: { revoked: true } });
    }
    return route.fallback();
  });
  return state;
}

/* ─── 环境预置 ─── */

async function presetLocalStorage(page: Page) {
  await page.addInitScript(
    ({ patientId }) => {
      localStorage.setItem(
        'yiqianji.app.v1',
        JSON.stringify({
          state: { onboarded: true, currentPatientId: patientId },
          version: 0,
        }),
      );
      localStorage.setItem('yiqianji.config.v1', JSON.stringify({ qwenApiKey: 'sk-test-e2e-key' }));
    },
    { patientId: PATIENT_ID },
  );
}

/** 用原生 IDB 写入患者档案 + 3 条血压记录（Dexie schema version 2） */
async function seedIndexedDB(page: Page) {
  await page.evaluate(async (patientId) => {
    const now = Date.now();
    const day = 86_400_000;

    const openDb = (version?: number) =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const req = version ? indexedDB.open('yiqianji', version) : indexedDB.open('yiqianji');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

    let db = await openDb();
    if (!db.objectStoreNames.contains('patients')) {
      // 应用还没打开过 DB：自建 schema（与 Dexie version(2) 保持一致）
      const v = db.version;
      db.close();
      db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('yiqianji', Math.max(v + 1, 2));
        req.onupgradeneeded = () => {
          const d = req.result;
          const mk = (name: string, indexes: string[]) => {
            if (d.objectStoreNames.contains(name)) return;
            const store = d.createObjectStore(name, { keyPath: 'id' });
            for (const idx of indexes) store.createIndex(idx, idx, { unique: false });
          };
          mk('patients', ['name', 'updatedAt']);
          mk('vitals', ['patientId', 'kind', 'occurredAt']);
          mk('symptoms', ['patientId', 'occurredAt']);
          mk('medications', ['patientId', 'takenAt']);
          mk('lifestyles', ['patientId', 'kind', 'occurredAt']);
          mk('reports', ['patientId', 'examinedAt']);
          mk('summaries', ['patientId', 'createdAt']);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    const tx = db.transaction(['patients', 'vitals'], 'readwrite');
    tx.objectStore('patients').put({
      id: patientId,
      name: '测试患者',
      gender: 'male',
      birthday: '',
      conditions: ['高血压'],
      allergies: [],
      avatarUrl: '',
      createdAt: now,
      updatedAt: now,
    });
    const bpRecords = [
      { id: 'v1', systolic: 126, diastolic: 80, at: now - 2 * day },
      { id: 'v2', systolic: 130, diastolic: 82, at: now - day },
      { id: 'v3', systolic: 128, diastolic: 81, at: now },
    ];
    for (const v of bpRecords) {
      tx.objectStore('vitals').put({
        id: v.id,
        patientId,
        kind: 'bp',
        value: { systolic: v.systolic, diastolic: v.diastolic },
        unit: 'mmHg',
        occurredAt: v.at,
        createdAt: v.at,
        updatedAt: v.at,
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, PATIENT_ID);
}

/* ─── 测试 ─── */

test('上传报告 → 核对异常 → 带来源摘要 → 匿名分享 → 撤销', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

  await presetLocalStorage(page);
  await mockAiEndpoint(page);
  const shareMock = await mockShareApi(page);

  // 1) 首次打开（让 Dexie 建库）→ seed IndexedDB → reload
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '医前记' })).toBeVisible();
  await seedIndexedDB(page);
  await page.reload();
  await expect(page.getByRole('heading', { name: '医前记' })).toBeVisible();

  // 2) 上传报告：正常项自动导入，异常项进入待核对
  await page.goto('/record?type=report');
  const uploadButton = page.getByRole('button', { name: '上传报告' });
  await expect(uploadButton).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
  await uploadButton.click();
  await expect(page.getByText('上传测试样例图片', { exact: true })).toBeVisible();
  await expect(page.getByAltText('脱敏合成综合检验报告单测试样例')).toBeVisible();
  await page.getByRole('button', { name: '使用测试样例并识别' }).click();

  const modal = page.locator('div.fixed').filter({ hasText: '报告核对' });
  await expect(page.getByText('报告核对', { exact: true })).toBeVisible();
  await expect(page.getByText(/已导入指标 · 2/)).toBeVisible();
  await expect(page.getByText(/待核对 · 1/)).toBeVisible();
  await expect(modal.getByText('白细胞')).toBeVisible();
  await expect(modal.getByText('血红蛋白')).toBeVisible();
  await expect(modal.getByText(/待核对 · 1/)).toBeVisible();

  // 3) 修正血小板 400 → 380 并确认
  const pendingItem = page.locator('li', { hasText: '血小板' });
  await expect(pendingItem.getByText('异常指标需确认')).toBeVisible();
  await pendingItem.locator('input[value="400"]').fill('380');
  await pendingItem.getByRole('button', { name: '确认' }).click();
  await expect(page.getByText('已修正')).toBeVisible();
  await expect(page.getByText(/待核对 ·/)).toHaveCount(0);
  await page.getByRole('button', { name: '完成' }).click();
  await expect(page.getByText('报告核对', { exact: true })).toHaveCount(0);

  // 上传属于记录流；医生版报告页只负责展示与核对，不再放上传入口
  await page.goto('/report');
  await expect(page.getByRole('button', { name: '上传报告' })).toHaveCount(0);

  // 报告时间线出现该报告卡片
  await expect(page.getByText('血常规检查报告')).toBeVisible();
  await expect(page.getByText(/测试医院/)).toBeVisible();

  // 关闭后仍可从档案重新打开，并编辑已自动导入的普通指标
  await page.getByRole('button', { name: '查看并核对报告：血常规检查报告' }).click();
  await expect(page.getByText('报告核对', { exact: true })).toBeVisible();
  const normalItem = page.locator('li', { hasText: '白细胞' });
  await normalItem.getByRole('button').click();
  await modal.getByRole('textbox', { name: '结果值' }).fill('5.4');
  await modal.getByRole('button', { name: '保存' }).click();
  await page.getByRole('button', { name: '完成' }).click();
  await page.getByRole('button', { name: '查看并核对报告：血常规检查报告' }).click();
  await expect(page.locator('li', { hasText: '白细胞' }).getByText('5.4')).toBeVisible();
  await page.getByRole('button', { name: '关闭' }).click();

  // 4) 生成带来源标签的摘要
  await page.goto('/summary');
  await page.getByRole('button', { name: '生成摘要' }).click();
  await expect(
    page.getByText('高血压患者随访，携带近期血压居家监测记录与血常规报告就诊。', { exact: true }),
  ).toBeVisible();

  // 来源芯片渲染：「记录 ×N」+ 指南短名
  const factChip = page.getByRole('button', { name: /记录 ×\d+/ }).first();
  await expect(factChip).toBeVisible();
  await expect(page.getByRole('button', { name: '高血压指南2024' })).toBeVisible();
  await expect(page.getByRole('button', { name: '糖尿病指南2024' })).toBeVisible();

  // 点击芯片展开事实/来源弹层
  await factChip.click();
  await expect(page.getByText('依据的本地记录')).toBeVisible();
  await page.getByRole('button', { name: '高血压指南2024' }).click();
  await expect(page.getByText(/中国高血压防治指南（2024年修订版）/)).toBeVisible();

  // 5) 匿名分享短链
  await page.getByRole('link', { name: '分享给医生' }).click();
  await expect(page.getByText('短链已生成')).toBeVisible();
  await expect(page.getByText(new RegExp(`/s/${SHARE_TOKEN}`))).toBeVisible();
  await expect(page.getByText(/有效期 24 小时 · 有效至/)).toBeVisible();

  // POST payload：v2 且默认匿名（无 patientName），患者 ID 被净化
  await expect.poll(() => shareMock.lastPostBody !== null).toBe(true);
  const payload = shareMock.lastPostBody!;
  expect(payload.v).toBe(2);
  expect(payload).not.toHaveProperty('patientName');
  expect((payload.summary as { patientId?: string }).patientId).toBe('shared');

  // 撤销前 GET 可读（mock 行为自检）
  const statusBefore = await page.evaluate(
    async (token) => (await fetch(`/api/share-summary?token=${token}`)).status,
    SHARE_TOKEN,
  );
  expect(statusBefore).toBe(200);

  // 6) 撤销链接
  await page.getByRole('button', { name: '立即撤销' }).click();
  await expect(page.getByText('分享已撤销')).toBeVisible();
  expect(shareMock.deleteCalled).toBe(true);

  // 撤销后 GET → 404
  const statusAfter = await page.evaluate(
    async (token) => (await fetch(`/api/share-summary?token=${token}`)).status,
    SHARE_TOKEN,
  );
  expect(statusAfter).toBe(404);

  // 7) 无未预期 console error
  // 白名单：favicon/SW/manifest 等静态资源噪音 + 上文故意触发的撤销后 404 资源加载日志
  const unexpected = consoleErrors.filter(
    (e) => !/favicon|service.?worker|manifest|DevTools|Failed to load resource/i.test(e),
  );
  expect(unexpected).toEqual([]);
});
