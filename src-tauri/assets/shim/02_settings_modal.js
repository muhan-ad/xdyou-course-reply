  // ==================== Tabbed Settings Modal ====================
  window.addEventListener('xrh-open-settings', (e) => {
    openSettingsModal(e?.detail?.tab || 'storage');
  });

  async function openSettingsModal(initialTab = 'storage') {
    const invoke = getInvoke();
    if (!invoke) return;

    let activeTab = initialTab;
    let defaultDir = '';
    let accountsResp = { activeId: null, accounts: [] };
    let aiCfg = {
      baseUrl: 'https://api.deepseek.com/v1',
      model: '',
      hasApiKey: false,
      visionFollowText: true,
      visionBaseUrl: '',
      visionModel: '',
      hasVisionApiKey: false,
    };
    let subCfg = {
      mode: 'local',
      localEngine: 'auto',
      localModel: 'auto',
      cloudBaseUrl: 'https://api.siliconflow.cn/v1',
      cloudModel: 'FunAudioLLM/SenseVoiceSmall',
      hasCloudApiKey: false,
    };
    let hwInfo = null;
    let hwLoading = false;
    let envInfo = null;
    let envBusy = false;
    let envProgressMsg = '';
    let useMirror = true;
    let logSummary = null;
    let ffmpegInfo = null;
    let fetchedModels = [];
    let pendingAiApiKey = '';
    let pendingVisionApiKey = '';
    let aiSubTab = 'text'; // 'text' | 'vision'
    let guideImgs = {}; // name -> data URL
    let usageStats = [];
    let usageRange = 'all'; // 'all' | '7d' | 'today'
    let pricingCfg = {
      visionFollowText: true,
      text: { currency: 'CNY', peak: { input: 2, output: 8, cached: 0.5 }, offPeakEnabled: false, offPeakStart: '00:30', offPeakEnd: '08:30', offPeak: { input: 1, output: 4, cached: 0.25 } },
      vision: { currency: 'CNY', peak: { input: 2, output: 8, cached: 0.5 }, offPeakEnabled: false, offPeakStart: '00:30', offPeakEnd: '08:30', offPeak: { input: 1, output: 4, cached: 0.25 } },
    };

    const parseHm = (str) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
      if (!m) return 0;
      return (Number(m[1]) * 60 + Number(m[2])) % 1440;
    };
    const isOffPeakAt = (ms, tierCfg) => {
      if (!tierCfg?.offPeakEnabled) return false;
      const d = new Date(Number(ms) || 0);
      const mins = d.getHours() * 60 + d.getMinutes();
      const s = parseHm(tierCfg.offPeakStart);
      const e = parseHm(tierCfg.offPeakEnd);
      if (s === e) return false;
      return s < e ? (mins >= s && mins < e) : (mins >= s || mins < e);
    };
    const calcEntryCost = (entry, tierCfg) => {
      if (!entry || !tierCfg) return 0;
      const tier = isOffPeakAt(entry.createdAtMs, tierCfg) ? tierCfg.offPeak : tierCfg.peak;
      const cached = Math.min(Number(entry.cachedTokens) || 0, Number(entry.promptTokens) || 0);
      const uncached = Math.max(0, (Number(entry.promptTokens) || 0) - cached);
      const outTok = Number(entry.completionTokens) || 0;
      return (uncached * (Number(tier?.input) || 0) + cached * (Number(tier?.cached) || 0) + outTok * (Number(tier?.output) || 0)) / 1e6;
    };
    let statusMsg = '';
    let statusColor = '#475569';
    let editingAcctId = null;

    try {
      [defaultDir, accountsResp, aiCfg, subCfg] = await Promise.all([
        invoke('get_default_save_dir').catch(() => ''),
        invoke('list_accounts').catch(() => ({ activeId: null, accounts: [] })),
        invoke('get_ai_config').catch(() => aiCfg),
        invoke('get_subtitle_config').catch(() => subCfg),
      ]);
    } catch {
      // ignore
    }
    let savedAiSnapshot = { baseUrl: aiCfg.baseUrl, model: aiCfg.model };

    const old = document.getElementById('xrh-settings-modal');
    if (old) old.remove();

    const modal = document.createElement('div');
    modal.id = 'xrh-settings-modal';
    modal.style.cssText =
      'position:fixed;inset:0;z-index:2147483500;background:rgba(15,23,42,.42);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;';

    function setMsg(text, color = '#166534') {
      statusMsg = text;
      statusColor = color;
      const el = modal.querySelector('#xrh-set-status');
      if (el) {
        el.textContent = text;
        el.style.color = color;
      }
    }

    function renderPanel() {
      let contentHtml = '';

      if (activeTab === 'storage') {
        contentHtml = `
          <h3 class="xrh-set-h">存储位置</h3>
          <div class="xrh-set-row" style="margin-top:12px;">
            <input id="xrh-set-dir" class="xrh-set-input" type="text" readonly value="${escapeHtml(defaultDir)}" placeholder="未设置" />
            <button id="xrh-set-pick-dir" class="xrh-set-btn is-primary" type="button">选择文件夹</button>
          </div>
          <div class="xrh-set-actions-inline">
            <button id="xrh-set-open-dir" class="xrh-set-btn" type="button" ${defaultDir ? '' : 'disabled'}>打开目录</button>
            <button id="xrh-set-clear-dir" class="xrh-set-btn" type="button" ${defaultDir ? '' : 'disabled'}>清除默认位置</button>
          </div>
          <div class="xrh-set-divider"></div>
          <div class="xrh-set-sub">数据备份与恢复</div>
          <div class="xrh-set-tip" style="margin:4px 0 10px;font-size:12px;color:#71717a;line-height:1.5;">
            打包备份全部 AI 历史记录、账号配置、课程/字幕扫描缓存、观看进度与默认路径（不含大体积模型与视频缓存）。恢复前会自动保留一份原数据备份。
          </div>
          <div class="xrh-set-actions-inline">
            <button id="xrh-set-backup-export" class="xrh-set-btn is-primary" type="button">一键备份 (.zip)</button>
            <button id="xrh-set-backup-import" class="xrh-set-btn" type="button">从备份恢复</button>
          </div>
        `;
      } else if (activeTab === 'accounts') {
        const listHtml =
          accountsResp.accounts.length === 0
            ? `<div class="xrh-set-empty">暂未保存账号</div>`
            : accountsResp.accounts
                .map((a) =>
                  editingAcctId === a.id
                    ? `
                  <div class="xrh-acct-row is-editing ${a.isActive ? 'is-active' : ''}">
                    <div class="xrh-acct-info" style="flex:1;min-width:0;margin-right:10px;">
                      <input id="xrh-acct-edit-input" class="xrh-set-input" type="text" maxlength="64" value="${escapeHtml(a.label)}" placeholder="输入新的用户名 / 备注名" style="height:30px;font-size:12.5px;" />
                      <div class="xrh-acct-user" style="margin-top:4px;">学号：${escapeHtml(a.username)}（仅修改显示名称，不影响登录与历史数据）</div>
                    </div>
                    <div class="xrh-acct-btns">
                      <button class="xrh-set-btn is-sm is-primary" data-edit-acct-save="${escapeHtml(a.id)}" type="button">保存</button>
                      <button class="xrh-set-btn is-sm" data-edit-acct-cancel type="button">取消</button>
                    </div>
                  </div>`
                    : `
                  <div class="xrh-acct-row ${a.isActive ? 'is-active' : ''}">
                    <div class="xrh-acct-info">
                      <div class="xrh-acct-name">
                        ${escapeHtml(a.label)}
                        ${a.isActive ? `<span class="xrh-acct-badge">当前</span>` : ''}
                      </div>
                      <div class="xrh-acct-user">${escapeHtml(a.username)}</div>
                    </div>
                    <div class="xrh-acct-btns">
                      <button class="xrh-set-btn is-sm" data-edit-acct="${escapeHtml(a.id)}" type="button">编辑</button>
                      ${
                        a.isActive
                          ? `<button class="xrh-set-btn is-sm" data-relogin-acct="${escapeHtml(a.id)}" type="button">重新登录</button>`
                          : `<button class="xrh-set-btn is-sm" data-switch-acct="${escapeHtml(a.id)}" type="button">切换登录</button>`
                      }
                      <button class="xrh-set-btn is-sm is-danger" data-del-acct="${escapeHtml(a.id)}" type="button">删除</button>
                    </div>
                  </div>`
                )
                .join('');

        contentHtml = `
          <h3 class="xrh-set-h">账号与自动登录</h3>
          <div class="xrh-acct-list" style="margin-top:12px;">${listHtml}</div>
          <div class="xrh-set-divider"></div>
          <div class="xrh-set-sub">添加 / 更新账号</div>
          <div class="xrh-set-grid">
            <input id="xrh-acct-label" class="xrh-set-input" type="text" placeholder="备注名" />
            <input id="xrh-acct-user" class="xrh-set-input" type="text" placeholder="西电学号" />
          </div>
          <div class="xrh-set-row" style="margin-top:8px;">
            <input id="xrh-acct-pass" class="xrh-set-input" type="password" placeholder="统一身份认证密码" />
            <button id="xrh-acct-save" class="xrh-set-btn" type="button">仅保存</button>
            <button id="xrh-acct-save-login" class="xrh-set-btn is-primary" type="button">保存并登录</button>
          </div>
        `;
      } else if (activeTab === 'ai') {
        const modelOptions = fetchedModels
          .map(
            (m) =>
              `<option value="${escapeHtml(m)}" ${m === aiCfg.model ? 'selected' : ''}>${escapeHtml(m)}</option>`
          )
          .join('');
        const presets = [
          ['https://api.deepseek.com/v1', 'deepseek-chat', 'DeepSeek'],
          ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus', '通义千问'],
          ['https://api.openai.com/v1', 'gpt-4o-mini', 'OpenAI'],
          ['http://127.0.0.1:11434/v1', 'qwen2.5:7b', 'Ollama 本地'],
        ];
        const normBase = (aiCfg.baseUrl || '').trim().replace(/\/+$/, '');
        const matchedPreset = presets.find(([u]) => u === normBase);
        const isCustomActive = Boolean(normBase && !matchedPreset);
        const presetBtnsHtml =
          presets
            .map(
              ([u, m, lbl]) =>
                `<button class="xrh-set-pill ${matchedPreset && matchedPreset[0] === u ? 'is-selected' : ''}" data-preset="${escapeHtml(u)}|${escapeHtml(m)}" type="button">${lbl}</button>`
            )
            .join('') +
          `<button class="xrh-set-pill ${isCustomActive ? 'is-selected' : ''}" data-preset="|" type="button">自定义</button>`;

        const subTabBar = `
          <div style="display:inline-flex;padding:3px;border-radius:8px;background:#f4f4f5;border:1px solid #e4e4e7;margin:10px 0 4px;">
            <button type="button" data-ai-subtab="text" style="padding:5px 14px;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;${aiSubTab === 'text' ? 'background:#fff;color:#09090b;box-shadow:0 1px 2px rgba(0,0,0,0.06);' : 'background:transparent;color:#71717a;'}">文字模型</button>
            <button type="button" data-ai-subtab="vision" style="padding:5px 14px;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;${aiSubTab === 'vision' ? 'background:#fff;color:#09090b;box-shadow:0 1px 2px rgba(0,0,0,0.06);' : 'background:transparent;color:#71717a;'}">识图模型</button>
          </div>`;

        const textPaneHtml = `
          <div class="xrh-preset-row" style="margin-top:8px;">
            ${presetBtnsHtml}
          </div>
          <label class="xrh-set-label">API Base URL</label>
          <input id="xrh-ai-base" class="xrh-set-input" type="text" value="${escapeHtml(aiCfg.baseUrl)}" placeholder="https://api.deepseek.com/v1" />

          <label class="xrh-set-label">API Key ${aiCfg.hasApiKey ? '<span style="color:#16a34a;font-weight:500;">（已加密保存）</span>' : '<span style="color:#d97706;font-weight:500;">（未保存）</span>'}</label>
          <div class="xrh-set-row">
            <input id="xrh-ai-key" class="xrh-set-input" type="password" value="${escapeHtml(pendingAiApiKey)}" placeholder="${aiCfg.hasApiKey ? '留空保持已保存的 Key，或输入新 Key 覆盖' : 'sk-...'}" />
            <button id="xrh-ai-fetch-models" class="xrh-set-btn" type="button">获取模型</button>
          </div>

          ${
            fetchedModels.length > 0
              ? `<label class="xrh-set-label">选择模型（${fetchedModels.length}）</label>
                 <select id="xrh-ai-model-select" class="xrh-set-input">${modelOptions}</select>`
              : ''
          }

          <label class="xrh-set-label">模型名称</label>
          <input id="xrh-ai-model" class="xrh-set-input" type="text" value="${escapeHtml(aiCfg.model)}" placeholder="手动输入模型 ID" />

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:4px;">
            <div>
              <label class="xrh-set-label">多节并发数</label>
              <select id="xrh-ai-concurrency" class="xrh-set-input">
                <option value="1" ${Number(aiCfg.concurrency || 3) === 1 ? 'selected' : ''}>1（串行，最稳）</option>
                <option value="2" ${Number(aiCfg.concurrency || 3) === 2 ? 'selected' : ''}>2（保守并行）</option>
                <option value="3" ${Number(aiCfg.concurrency || 3) === 3 ? 'selected' : ''}>3（推荐）</option>
                <option value="5" ${Number(aiCfg.concurrency || 3) === 5 ? 'selected' : ''}>5（高速并行）</option>
              </select>
            </div>
            <div>
              <label class="xrh-set-label">深度思考强度</label>
              <select id="xrh-ai-reasoning" class="xrh-set-input">
                <option value="default" ${(aiCfg.reasoningEffort || 'default') === 'default' ? 'selected' : ''}>默认（模型自带）</option>
                <option value="low" ${aiCfg.reasoningEffort === 'low' ? 'selected' : ''}>低（更省 Token）</option>
                <option value="off" ${aiCfg.reasoningEffort === 'off' ? 'selected' : ''}>关闭（更快更省）</option>
              </select>
            </div>
          </div>`;

        const visionPaneHtml = `
          <div style="border:1px solid #e4e4e7;border-radius:10px;padding:14px;background:#fafafa;margin-top:10px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div>
                <div style="font-size:13px;font-weight:600;color:#09090b;">识图（视觉）模型</div>
                <div style="font-size:12px;color:#71717a;margin-top:2px;">用于 PPT 预览页「AI 筛选废页」（默认关闭思考以提速省费）。</div>
              </div>
              <label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500;color:#18181b;cursor:pointer;white-space:nowrap;">
                <input id="xrh-vision-follow" type="checkbox" ${aiCfg.visionFollowText !== false ? 'checked' : ''} />
                跟随文字模型
              </label>
            </div>
            ${
              aiCfg.visionFollowText === false
                ? `<div style="margin-top:12px;padding-top:12px;border-top:1px solid #e4e4e7;">
                     <label class="xrh-set-label" style="margin-top:0;">API Base URL（留空沿用文字模型地址）</label>
                     <input id="xrh-vision-base" class="xrh-set-input" type="text" value="${escapeHtml(aiCfg.visionBaseUrl || '')}" placeholder="${escapeHtml(aiCfg.baseUrl || 'https://api.openai.com/v1')}" />
                     <label class="xrh-set-label">API Key ${aiCfg.hasVisionApiKey ? '<span style="color:#16a34a;font-weight:500;">（已加密保存）</span>' : '<span style="color:#71717a;font-weight:500;">（留空沿用文字模型 Key）</span>'}</label>
                     <input id="xrh-vision-key" class="xrh-set-input" type="password" value="${escapeHtml(pendingVisionApiKey)}" placeholder="${aiCfg.hasVisionApiKey ? '留空保持已保存的 Key，或输入新 Key 覆盖' : '留空沿用文字模型 Key，或填写独立 Key'}" />
                     <label class="xrh-set-label">识图模型名称</label>
                     <input id="xrh-vision-model" class="xrh-set-input" type="text" value="${escapeHtml(aiCfg.visionModel || '')}" placeholder="如 gpt-4o / qwen-vl-max / gemini-2.5-flash" />
                   </div>`
                : `<div style="margin-top:10px;font-size:12px;color:#52525b;">当前将直接使用文字模型：<code>${escapeHtml(aiCfg.model || '未配置')}</code></div>`
            }
          </div>`;

        contentHtml = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <h3 class="xrh-set-h" style="margin:0;">AI 模型配置</h3>
            ${subTabBar}
          </div>
          ${aiSubTab === 'vision' ? visionPaneHtml : textPaneHtml}

          <div class="xrh-set-actions-inline" style="margin-top:14px;gap:8px;">
            <button id="xrh-ai-save" class="xrh-set-btn is-primary" type="button">保存 AI 配置</button>
            ${aiSubTab === 'text' ? '<button id="xrh-ai-test" class="xrh-set-btn" type="button">测试连接</button>' : ''}
          </div>
        `;
      } else if (activeTab === 'subtitle') {
        const isLocal = subCfg.mode !== 'cloud';
        const hwText = hwLoading
          ? '正在检测本机设备…'
          : hwInfo
            ? `${escapeHtml(hwInfo.summary)} · 推荐 ${escapeHtml(hwInfo.recommendedModel)}`
            : '点击右侧检测本机显卡与内存';
        contentHtml = `
          <h3 class="xrh-set-h">字幕生成</h3>
          <div class="xrh-preset-row" style="margin:10px 0 12px;">
            <button class="xrh-set-pill ${isLocal ? 'is-selected' : ''}" data-sub-mode="local" type="button">本地免费生成</button>
            <button class="xrh-set-pill ${!isLocal ? 'is-selected' : ''}" data-sub-mode="cloud" type="button">云端字幕接口</button>
          </div>
          ${
            isLocal
              ? (() => {
                  const targetModel =
                    subCfg.localModel && subCfg.localModel !== 'auto'
                      ? subCfg.localModel
                      : hwInfo?.recommendedModel || 'small';
                  const hasFw = envInfo ? envInfo.fasterWhisperInstalled : null;
                  const showCudaRow = Boolean(envInfo?.hasNvidia || hwInfo?.hasNvidia);
                  const cudaReady = Boolean(envInfo?.cudaLibsInstalled);
                  const downloaded = envInfo?.downloadedModels || [];
                  const isModelReady = downloaded.includes(targetModel);
                  return `
                <div class="xrh-hw-box">
                  <div class="xrh-hw-txt">${hwText}</div>
                  <button id="xrh-sub-detect-hw" class="xrh-set-btn is-sm" type="button" ${hwLoading ? 'disabled' : ''}>检测设备</button>
                </div>
                <div class="xrh-hw-box">
                  <div class="xrh-hw-txt">faster-whisper：${hasFw === null ? '检测中…' : hasFw ? '<span style="color:#16a34a;">已安装</span>' : '<span style="color:#d97706;">未安装</span>'}</div>
                  ${
                    hasFw === false
                      ? `<button id="xrh-sub-install-fw" class="xrh-set-btn is-sm is-primary" type="button" ${envBusy ? 'disabled' : ''}>一键安装</button>`
                      : `<button id="xrh-sub-refresh-env" class="xrh-set-btn is-sm" type="button" ${envBusy ? 'disabled' : ''}>刷新状态</button>`
                  }
                </div>
                ${
                  showCudaRow
                    ? `<div class="xrh-hw-box">
                         <div class="xrh-hw-txt">CUDA 12 加速库：${cudaReady ? '<span style="color:#16a34a;">已就绪</span>' : '<span style="color:#d97706;">缺失（独显需要）</span>'}</div>
                         ${
                           cudaReady
                             ? `<span style="font-size:11px;color:#64748b;">cuBLAS / cuDNN</span>`
                             : `<button id="xrh-sub-install-cuda" class="xrh-set-btn is-sm is-primary" type="button" ${envBusy ? 'disabled' : ''}>一键补齐</button>`
                         }
                       </div>`
                    : ''
                }
                <label class="xrh-set-label">本地模型档位</label>
                <select id="xrh-sub-local-model" class="xrh-set-input">
                  <option value="auto" ${subCfg.localModel === 'auto' ? 'selected' : ''}>自动匹配（按本机设备推荐）</option>
                  <option value="large-v3-turbo" ${subCfg.localModel === 'large-v3-turbo' ? 'selected' : ''}>faster-whisper large-v3-turbo（高精度 / 推荐独显）</option>
                  <option value="medium" ${subCfg.localModel === 'medium' ? 'selected' : ''}>faster-whisper medium（均衡）</option>
                  <option value="small" ${subCfg.localModel === 'small' ? 'selected' : ''}>faster-whisper small（均衡轻快）</option>
                  <option value="base" ${subCfg.localModel === 'base' ? 'selected' : ''}>faster-whisper base（轻量 / 核显 CPU）</option>
                </select>
                <div class="xrh-hw-box" style="margin-top:10px;">
                  <div class="xrh-hw-txt">模型 ${escapeHtml(targetModel)}：${isModelReady ? '<span style="color:#16a34a;">已下载</span>' : '<span style="color:#64748b;">未下载</span>'}</div>
                  <div style="display:flex;align-items:center;gap:8px;">
                    <label style="font-size:11px;color:#475569;display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                      <input id="xrh-sub-mirror" type="checkbox" ${useMirror ? 'checked' : ''} /> 国内镜像
                    </label>
                    <button id="xrh-sub-dl-model" class="xrh-set-btn is-sm ${isModelReady ? '' : 'is-primary'}" type="button" ${envBusy || hasFw === false ? 'disabled' : ''}>${isModelReady ? '重新下载' : '下载模型'}</button>
                  </div>
                </div>
                ${envProgressMsg ? `<div style="font-size:12px;color:#1d4ed8;font-weight:600;margin-top:4px;" id="xrh-sub-env-prog">${escapeHtml(envProgressMsg)}</div>` : ''}
              `;
                })()
              : `
                <div class="xrh-preset-row">
                  <button class="xrh-set-pill" data-sub-preset="https://api.siliconflow.cn/v1|FunAudioLLM/SenseVoiceSmall" type="button">SiliconFlow SenseVoice</button>
                  <button class="xrh-set-pill" data-sub-preset="https://api.openai.com/v1|whisper-1" type="button">OpenAI Whisper</button>
                  <button class="xrh-set-pill" data-sub-preset="|" type="button">自定义</button>
                </div>
                <label class="xrh-set-label">字幕 API Base URL</label>
                <input id="xrh-sub-cloud-base" class="xrh-set-input" type="text" value="${escapeHtml(subCfg.cloudBaseUrl)}" placeholder="https://api.siliconflow.cn/v1" />
                <label class="xrh-set-label">字幕 API Key</label>
                <input id="xrh-sub-cloud-key" class="xrh-set-input" type="password" placeholder="${subCfg.hasCloudApiKey ? '已保存' : 'sk-...'}" />
                <label class="xrh-set-label">语音转写模型</label>
                <input id="xrh-sub-cloud-model" class="xrh-set-input" type="text" value="${escapeHtml(subCfg.cloudModel)}" placeholder="FunAudioLLM/SenseVoiceSmall" />
              `
          }
          <div class="xrh-set-actions-inline" style="margin-top:14px;">
            <button id="xrh-sub-save" class="xrh-set-btn is-primary" type="button">保存字幕设置</button>
          </div>
        `;
      } else if (activeTab === 'usage') {
        const now = Date.now();
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const filtered = (usageStats || []).filter((e) => {
          const ts = Number(e.createdAtMs) || 0;
          if (usageRange === 'today') return ts >= startOfToday.getTime();
          if (usageRange === '7d') return ts >= now - 7 * 86400 * 1000;
          return true;
        });
        const agg = (list, cfgObj) => {
          let count = 0, pt = 0, ct = 0, ca = 0, imgs = 0, durMs = 0, cost = 0, peakCnt = 0, offCnt = 0;
          for (const e of list) {
            count++;
            pt += Number(e.promptTokens) || 0;
            ct += Number(e.completionTokens) || 0;
            ca += Number(e.cachedTokens) || 0;
            imgs += Number(e.imageCount) || 0;
            durMs += Number(e.durationMs) || 0;
            cost += calcEntryCost(e, cfgObj);
            if (isOffPeakAt(e.createdAtMs, cfgObj)) offCnt++;
            else peakCnt++;
          }
          const hitRate = pt > 0 ? Math.round((ca / pt) * 1000) / 10 : 0;
          const avgSec = count > 0 && durMs > 0 ? (durMs / count / 1000).toFixed(1) : '—';
          const sym = cfgObj?.currency === 'USD' ? '$' : '¥';
          return { count, pt, ct, ca, imgs, hitRate, avgSec, cost, peakCnt, offCnt, sym };
        };
        const textList = filtered.filter((e) => e.kind === 'text_extract' || e.kind === 'text_summary');
        const visList = filtered.filter((e) => e.kind === 'vision_ppt');
        const tAgg = agg(textList, pricingCfg.text);
        const effVisionPricing = pricingCfg.visionFollowText !== false ? pricingCfg.text : pricingCfg.vision;
        const vAgg = agg(visList, effVisionPricing);

        const renderVisionPriceCard = () => {
          const follow = pricingCfg.visionFollowText !== false;
          return `
            <div style="border:1px solid #e4e4e7;border-radius:10px;padding:12px;background:#fafafa;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
                <strong style="font-size:13px;color:#09090b;">识图模型单价</strong>
                <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:#18181b;cursor:pointer;white-space:nowrap;">
                  <input id="xrh-pr-vision-follow" type="checkbox" ${follow ? 'checked' : ''} />
                  跟随文字模型
                </label>
              </div>
              ${
                follow
                  ? `<div style="font-size:12px;color:#71717a;line-height:1.6;">当前已跟随「文字模型单价」与峰谷计价设置（币种与单价完全同步）。取消勾选可独立配置。</div>`
                  : renderPriceEditorInner('vision', pricingCfg.vision)
              }
            </div>`;
        };
        const renderPriceEditorInner = (prefix, cfgObj) => `
            <div style="display:flex;align-items:center;justify-content:flex-end;margin-bottom:6px;">
              <select id="xrh-pr-${prefix}-cur" class="xrh-set-input" style="width:92px;padding:4px 8px;height:28px;">
                <option value="CNY" ${cfgObj.currency !== 'USD' ? 'selected' : ''}>¥ CNY</option>
                <option value="USD" ${cfgObj.currency === 'USD' ? 'selected' : ''}>$ USD</option>
              </select>
            </div>
            <div style="font-size:11px;color:#71717a;margin-bottom:6px;">常规 / 峰时单价（每百万 tokens）</div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px;">
              <div><label class="xrh-set-label" style="margin-top:0;">输入</label><input id="xrh-pr-${prefix}-pi" class="xrh-set-input" type="number" step="0.01" value="${cfgObj.peak?.input ?? 0}" /></div>
              <div><label class="xrh-set-label" style="margin-top:0;">输出</label><input id="xrh-pr-${prefix}-po" class="xrh-set-input" type="number" step="0.01" value="${cfgObj.peak?.output ?? 0}" /></div>
              <div><label class="xrh-set-label" style="margin-top:0;">缓存命中</label><input id="xrh-pr-${prefix}-pc" class="xrh-set-input" type="number" step="0.01" value="${cfgObj.peak?.cached ?? 0}" /></div>
            </div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:#18181b;cursor:pointer;margin-bottom:6px;">
              <input id="xrh-pr-${prefix}-off-en" type="checkbox" ${cfgObj.offPeakEnabled ? 'checked' : ''} />
              启用峰谷计价（按每条记录时间戳自动计时分类）
            </label>
            ${
              cfgObj.offPeakEnabled
                ? `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:6px;">
                     <div><label class="xrh-set-label" style="margin-top:0;">谷时开始</label><input id="xrh-pr-${prefix}-os" class="xrh-set-input" type="time" value="${escapeHtml(cfgObj.offPeakStart || '00:30')}" /></div>
                     <div><label class="xrh-set-label" style="margin-top:0;">谷时结束</label><input id="xrh-pr-${prefix}-oe" class="xrh-set-input" type="time" value="${escapeHtml(cfgObj.offPeakEnd || '08:30')}" /></div>
                   </div>
                   <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
                     <div><label class="xrh-set-label" style="margin-top:0;">谷时输入</label><input id="xrh-pr-${prefix}-oi" class="xrh-set-input" type="number" step="0.01" value="${cfgObj.offPeak?.input ?? 0}" /></div>
                     <div><label class="xrh-set-label" style="margin-top:0;">谷时输出</label><input id="xrh-pr-${prefix}-oo" class="xrh-set-input" type="number" step="0.01" value="${cfgObj.offPeak?.output ?? 0}" /></div>
                     <div><label class="xrh-set-label" style="margin-top:0;">谷时缓存</label><input id="xrh-pr-${prefix}-oc" class="xrh-set-input" type="number" step="0.01" value="${cfgObj.offPeak?.cached ?? 0}" /></div>
                   </div>`
                : ''
            }`;
        const renderPriceEditor = (prefix, title, cfgObj) => `
          <div style="border:1px solid #e4e4e7;border-radius:10px;padding:12px;background:#fafafa;">
            <strong style="display:block;font-size:13px;color:#09090b;margin-bottom:4px;">${title}</strong>
            ${renderPriceEditorInner(prefix, cfgObj)}
          </div>`;

        contentHtml = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <h3 class="xrh-set-h" style="margin:0;">用量统计与费用估算</h3>
            <div style="display:flex;gap:6px;">
              <button type="button" class="xrh-set-btn is-sm ${usageRange === 'all' ? 'is-primary' : ''}" data-usage-range="all">全部</button>
              <button type="button" class="xrh-set-btn is-sm ${usageRange === '7d' ? 'is-primary' : ''}" data-usage-range="7d">近 7 天</button>
              <button type="button" class="xrh-set-btn is-sm ${usageRange === 'today' ? 'is-primary' : ''}" data-usage-range="today">今日</button>
              <button type="button" class="xrh-set-btn is-sm is-danger" id="xrh-usage-clear">清空统计</button>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px;">
            <div style="border:1px solid #dbeafe;background:#f8fbff;border-radius:10px;padding:12px;">
              <div style="font-size:13px;font-weight:700;color:#1d4ed8;margin-bottom:8px;">文字模型消耗（提取 + 总结）</div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:12px;color:#3f3f46;font-variant-numeric:tabular-nums;">
                <span>请求次数：<strong>${tAgg.count}</strong></span>
                <span>缓存命中率：<strong>${tAgg.pt > 0 ? `${tAgg.hitRate}%` : '—'}</strong></span>
                <span>总输入：<strong>${tAgg.pt.toLocaleString()}</strong></span>
                <span>总输出：<strong>${tAgg.ct.toLocaleString()}</strong></span>
                <span>总缓存：<strong>${tAgg.ca.toLocaleString()}</strong></span>
                <span>峰/谷次数：<strong>${tAgg.peakCnt}/${tAgg.offCnt}</strong></span>
              </div>
              <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #bfdbfe;font-size:12px;color:#1e3a8a;">
                估算费用：<strong style="font-size:15px;">≈ ${tAgg.sym}${tAgg.cost.toFixed(4)}</strong>
              </div>
            </div>
            <div style="border:1px solid #e9d5ff;background:#faf5ff;border-radius:10px;padding:12px;">
              <div style="font-size:13px;font-weight:700;color:#7c3aed;margin-bottom:8px;">识图模型消耗（PPT 废页筛选）</div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:12px;color:#3f3f46;font-variant-numeric:tabular-nums;">
                <span>筛选次数：<strong>${vAgg.count}</strong></span>
                <span>累计图片：<strong>${vAgg.imgs} 张</strong></span>
                <span>总输入：<strong>${vAgg.pt.toLocaleString()}</strong></span>
                <span>总输出：<strong>${vAgg.ct.toLocaleString()}</strong></span>
                <span>平均耗时：<strong>${vAgg.avgSec === '—' ? '—' : `${vAgg.avgSec}s`}</strong></span>
                <span>峰/谷次数：<strong>${vAgg.peakCnt}/${vAgg.offCnt}</strong></span>
              </div>
              <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #d8b4fe;font-size:12px;color:#5b21b6;">
                估算费用：<strong style="font-size:15px;">≈ ${vAgg.sym}${vAgg.cost.toFixed(4)}</strong>
              </div>
            </div>
          </div>
          <div style="font-size:11px;color:#71717a;margin-top:6px;">注：OpenAI 兼容接口仅返回 Token 数不返回真实账单金额，下方单价仅供本地估算，可按你的服务商自行调整。</div>
          <div class="xrh-set-divider"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
            ${renderPriceEditor('text', '文字模型单价', pricingCfg.text)}
            ${renderVisionPriceCard()}
          </div>
          <div class="xrh-set-actions-inline" style="margin-top:12px;">
            <button id="xrh-pricing-save" class="xrh-set-btn is-primary" type="button">保存单价配置</button>
          </div>
        `;
      } else if (activeTab === 'tutorial') {
        const imgBox = (key, alt) =>
          guideImgs[key]
            ? `<img src="${guideImgs[key]}" alt="${escapeHtml(alt)}" data-guide-zoom="${escapeHtml(key)}" style="width:100%;border-radius:8px;border:1px solid #e4e4e7;cursor:zoom-in;display:block;margin-top:8px;" />`
            : `<div style="margin-top:8px;padding:18px;text-align:center;font-size:12px;color:#71717a;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px;">正在加载真实界面截图…</div>`;
        contentHtml = `
          <h3 class="xrh-set-h">教程</h3>
          <div style="margin-top:10px;padding:12px 14px;border:1px solid #bfdbfe;background:#eff6ff;border-radius:10px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="font-size:13px;font-weight:700;color:#1e3a8a;">新手引导</div>
              <div style="font-size:12px;color:#1e40af;margin-top:2px;">快速了解核心功能（退出后自动清除示例课程）。</div>
            </div>
            <button id="xrh-guide-replay" class="xrh-set-btn is-primary" type="button">重新观看新手引导</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:12px;margin-top:12px;">
            <div style="border:1px solid #e4e4e7;border-radius:10px;padding:12px;background:#fff;">
              <div style="font-size:13px;font-weight:700;color:#09090b;">1. 课程回放</div>
              <div style="font-size:12px;color:#52525b;line-height:1.6;margin-top:3px;">查看课程回放，多倍速播放，目录样式优化；支持多线程下载视频（带屏幕预览）、下载字幕与查看目录。</div>
              ${imgBox('home.jpg', '课程回放首页')}
              ${imgBox('player.jpg', '双屏播放器与课程目录')}
            </div>
            <div style="border:1px solid #e4e4e7;border-radius:10px;padding:12px;background:#fff;">
              <div style="font-size:13px;font-weight:700;color:#09090b;">2. AI 总结与提取</div>
              <div style="font-size:12px;color:#52525b;line-height:1.6;margin-top:3px;">根据字幕内容自动提取考试重点、课程要求，归纳总结课堂上提到的知识点，可导出数据包借助外部AI处理。</div>
              ${imgBox('ai_extract.jpg', 'AI 要点提取与跳转按钮')}
            </div>
            <div style="border:1px solid #e4e4e7;border-radius:10px;padding:12px;background:#fff;">
              <div style="font-size:13px;font-weight:700;color:#09090b;">3. PPT 提取管理系统</div>
              <div style="font-size:12px;color:#52525b;line-height:1.6;margin-top:3px;">抽帧视频提取PPT，AI辅助筛选，也可导出数据包供外部AI处理。</div>
              ${imgBox('ppt_hub.jpg', 'PPT 提取管理系统')}
              ${imgBox('ppt_filter.jpg', 'PPT 预览筛选弹窗')}
            </div>
            <div style="border:1px solid #e4e4e7;border-radius:10px;padding:12px;background:#fafafa;">
              <div style="font-size:13px;font-weight:700;color:#09090b;">4. 字幕生成与多账号</div>
              <div style="font-size:12px;color:#52525b;line-height:1.6;margin-top:3px;">缺少字幕的视频可以调用本地工具进行提取；支持多账号登录、用量统计与一键备份/恢复 (.zip)。</div>
            </div>
          </div>
          <div style="font-size:11px;color:#71717a;margin-top:8px;">提示：点击任意真实界面截图可放大查看。</div>
        `;
      } else if (activeTab === 'sponsor') {
        contentHtml = `
          <h3 class="xrh-set-h">赞赏支持</h3>
          <p class="xrh-set-p">如果「西电课程回放中心」帮到你了，欢迎请慕寒喝杯奶茶 ☕（完全自愿，感谢支持！）</p>
          <div style="margin-top:10px;border:1px solid #e4e4e7;border-radius:14px;padding:22px;background:#fafafa;display:flex;flex-direction:column;align-items:center;gap:12px;">
            ${
              guideImgs['sponsor.png']
                ? `<img src="${guideImgs['sponsor.png']}" alt="慕寒的赞赏码" data-guide-zoom="sponsor.png" style="width:270px;max-width:100%;border-radius:12px;border:1px solid #e4e4e7;background:#fff;box-shadow:0 8px 24px rgba(9,9,11,0.08);cursor:zoom-in;display:block;" />`
                : `<div style="width:270px;height:270px;display:flex;align-items:center;justify-content:center;font-size:12px;color:#71717a;background:#fff;border:1px dashed #cbd5e1;border-radius:12px;">正在加载赞赏码…</div>`
            }
            <div style="font-size:12px;color:#52525b;">微信扫码赞赏 · 点击二维码可放大查看</div>
          </div>
        `;
      } else if (activeTab === 'appearance') {
        const ap = readAppearance();
        const isDark = readTheme() === 'dark';
        const barOpts = [
          ['#d97706', '暖金（默认）'],
          ['#3b82f6', '雾蓝'],
          ['#8b5cf6', '淡紫'],
          ['#8a8d93', '中性灰'],
          ['#0d9488', '青绿'],
        ];
        contentHtml = `
          <h3 class="xrh-set-h">外观与深色模式</h3>
          <p class="xrh-set-p">深色模式默认采用柔和低亮度配色；下面的参数只影响深色模式，拖动即时生效并自动保存。</p>
          <div class="xrh-set-card" style="margin-bottom:12px;">
            <div class="xrh-set-card-row">
              <div>
                <div class="xrh-set-card-title">显示模式</div>
                <div class="xrh-set-card-desc">也可以点击窗口右上角的太阳按钮快速切换</div>
              </div>
              <button id="xrh-ap-mode" class="xrh-set-btn ${isDark ? 'is-primary' : ''}" type="button">${isDark ? '当前：深色模式' : '当前：浅色模式'}</button>
            </div>
          </div>
          <div class="xrh-set-card">
            <div class="xrh-set-card-title" style="margin-bottom:6px;">深色模式参数</div>
            <div class="xrh-ap-row">
              <span>界面亮度 <b id="xrh-ap-b-val">${ap.b.toFixed(2)}</b></span>
              <input id="xrh-ap-b" type="range" min="0.85" max="1" step="0.01" value="${ap.b}" />
            </div>
            <div class="xrh-ap-row">
              <span>对比度 <b id="xrh-ap-c-val">${ap.c.toFixed(2)}</b></span>
              <input id="xrh-ap-c" type="range" min="0.85" max="1" step="0.01" value="${ap.c}" />
            </div>
            <div class="xrh-ap-row">
              <span>饱和度 <b id="xrh-ap-s-val">${ap.s.toFixed(2)}</b></span>
              <input id="xrh-ap-s" type="range" min="0.8" max="1" step="0.02" value="${ap.s}" />
            </div>
            <div class="xrh-ap-row">
              <span>背景底色</span>
              <input id="xrh-ap-bg" type="color" value="${ap.bg}" />
            </div>
            <div class="xrh-ap-row">
              <span>进度条颜色</span>
              <select id="xrh-ap-bar" class="xrh-set-input" style="height:32px;width:150px;">
                ${barOpts.map(([v, t]) => `<option value="${v}" ${ap.bar === v ? 'selected' : ''}>${t}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="xrh-set-actions-inline">
            <button id="xrh-ap-reset" class="xrh-set-btn" type="button">恢复默认参数</button>
          </div>
        `;
      } else if (activeTab === 'logs') {
        const sum = logSummary || { path: '', totalLines: 0, errorCount: 0, summaryText: '正在读取今日日志…' };
        contentHtml = `
          <h3 class="xrh-set-h">错误日志</h3>
          <p class="xrh-set-p">按天自动记录前后端异常、Python 转写 stderr、AI/下载错误（自动脱敏 API Key 与认证参数，保留最近 7 天）。</p>
          <div class="xrh-set-card">
            <div class="xrh-set-card-row">
              <div>
                <div class="xrh-set-card-title">今日记录概览</div>
                <div class="xrh-set-card-desc">${sum.totalLines} 行日志 · <span style="color:${sum.errorCount > 0 ? '#dc2626' : '#059669'};font-weight:600;">${sum.errorCount} 条错误/警告</span></div>
              </div>
              <div style="display:flex;gap:6px;">
                <button id="xrh-log-refresh" class="xrh-set-btn is-sm" type="button">刷新</button>
                <button id="xrh-log-copy" class="xrh-set-btn is-sm is-primary" type="button">复制今日错误摘要</button>
              </div>
            </div>
            <pre class="xrh-log-pre">${escapeHtml(sum.summaryText || '暂无错误记录')}</pre>
          </div>
          <div class="xrh-set-actions-inline" style="margin-top:12px;">
            <button id="xrh-log-open-dir" class="xrh-set-btn" type="button">打开日志文件夹</button>
            <button id="xrh-log-clear-old" class="xrh-set-btn is-danger" type="button">清空旧日志</button>
          </div>
          <div class="xrh-set-card" style="margin-top:14px;">
            <div class="xrh-set-card-row">
              <div>
                <div class="xrh-set-card-title">视频合成组件 (ffmpeg)</div>
                <div class="xrh-set-card-desc">${ffmpegInfo ? (ffmpegInfo.installed ? `已就绪 · ${escapeHtml(ffmpegInfo.path)}` : '未安装（安装后可极速合并左右并排双屏视频）') : '点击检测本机 ffmpeg 状态'}</div>
              </div>
              <div style="display:flex;gap:6px;">
                ${ffmpegInfo && !ffmpegInfo.installed ? `<button id="xrh-ff-install" class="xrh-set-btn is-sm is-primary" type="button">一键安装</button>` : ''}
                <button id="xrh-ff-check" class="xrh-set-btn is-sm" type="button">检测</button>
              </div>
            </div>
          </div>
        `;
      }

      modal.innerHTML = `
        <style>
          /* Settings Dialog redesigned referencing shadcn/ui (Dialog, Tabs, Card, Form, Button) */
          .xrh-set-dialog { width: 780px; max-width: 95vw; height: 570px; max-height: 90vh; background:#ffffff; border-radius:14px; border:1px solid #e4e4e7; display:flex; overflow:hidden; box-shadow:0 24px 60px rgba(9,9,11,.18), 0 4px 16px rgba(9,9,11,.06); color:#09090b; }
          .xrh-set-nav { width: 196px; background:#fafafa; border-right:1px solid #e4e4e7; padding:18px 12px; display:flex; flex-direction:column; gap:3px; flex-shrink:0; }
          .xrh-set-nav-title { font-size:15px; font-weight:600; padding:2px 10px 14px; color:#09090b; letter-spacing:-0.01em; }
          .xrh-set-tab { border:none; background:transparent; text-align:left; padding:8px 10px; border-radius:8px; font-size:13px; font-weight:500; color:#52525b; cursor:pointer; display:flex; align-items:center; gap:8px; transition:background .15s, color .15s; }
          .xrh-set-tab svg { width:15px; height:15px; flex-shrink:0; opacity:.75; }
          .xrh-set-tab:hover { background:#f4f4f5; color:#09090b; }
          .xrh-set-tab.is-active { background:#ffffff; color:#09090b; font-weight:600; box-shadow:0 1px 2px rgba(9,9,11,.06); border:1px solid #e4e4e7; }
          .xrh-set-tab.is-active svg { color:#2563eb; opacity:1; }
          .xrh-set-body { flex:1; min-width:0; padding:22px 26px; display:flex; flex-direction:column; overflow-y:auto; background:#ffffff; }
          .xrh-set-h { margin:0 0 4px; font-size:17px; font-weight:600; letter-spacing:-0.02em; color:#09090b; }
          .xrh-set-p { margin:0 0 14px; font-size:12.5px; color:#71717a; line-height:1.55; }
          .xrh-set-label { display:block; font-size:12px; font-weight:500; color:#27272a; margin:10px 0 5px; }
          .xrh-set-input { width:100%; height:36px; padding:0 11px; border:1px solid #e4e4e7; border-radius:8px; font-size:13px; background:#fff; color:#09090b; outline:none; box-sizing:border-box; transition:border-color .15s, box-shadow .15s; }
          .xrh-set-input:focus { border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.10); }
          .xrh-set-row { display:flex; gap:8px; align-items:center; }
          .xrh-set-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
          .xrh-set-btn { height:34px; padding:0 13px; border-radius:8px; border:1px solid #e4e4e7; background:#fff; color:#09090b; font-size:12.5px; font-weight:500; cursor:pointer; white-space:nowrap; transition:background .15s, border-color .15s; }
          .xrh-set-btn:hover:not(:disabled) { background:#f4f4f5; border-color:#d4d4d8; }
          .xrh-set-btn:disabled { opacity:.5; cursor:not-allowed; }
          .xrh-set-btn.is-primary { background:#2563eb; border-color:#2563eb; color:#fff; }
          .xrh-set-btn.is-primary:hover:not(:disabled) { background:#1d4ed8; }
          .xrh-set-btn.is-sm { height:28px; padding:0 10px; font-size:11.5px; border-radius:7px; }
          .xrh-set-btn.is-danger { color:#dc2626; border-color:#fecaca; background:#fef2f2; }
          .xrh-set-btn.is-danger:hover:not(:disabled) { background:#fee2e2; border-color:#fca5a5; }
          .xrh-set-card { border:1px solid #e4e4e7; border-radius:10px; padding:12px 14px; background:#fafafa; }
          .xrh-set-card-row { display:flex; align-items:center; justify-content:space-between; gap:12px; }
          .xrh-set-card-title { font-size:13px; font-weight:600; color:#09090b; }
          .xrh-set-card-desc { font-size:12px; color:#71717a; margin-top:2px; word-break:break-all; }
          .xrh-ap-row { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:7px 0; font-size:12.5px; color:#3f3f46; border-bottom:1px dashed #e4e4e7; }
          .xrh-ap-row:last-child { border-bottom:none; }
          .xrh-ap-row b { color:#09090b; font-variant-numeric:tabular-nums; margin-left:4px; }
          .xrh-ap-row input[type=range] { width:190px; accent-color:#2563eb; }
          .xrh-ap-row input[type=color] { width:36px; height:26px; padding:0; border:1px solid #d4d4d8; border-radius:6px; background:#fff; cursor:pointer; }
          .xrh-log-pre { margin:10px 0 0; max-height:175px; overflow:auto; padding:10px 12px; border-radius:8px; border:1px solid #e4e4e7; background:#0f172a; color:#e2e8f0; font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace; font-size:11px; line-height:1.5; white-space:pre-wrap; word-break:break-all; }
          .xrh-set-actions-inline { display:flex; gap:8px; margin-top:10px; flex-wrap:wrap; }
          .xrh-set-divider { height:1px; background:#f4f4f5; margin:16px 0 12px; }
          .xrh-set-sub { font-size:13px; font-weight:600; margin-bottom:8px; color:#09090b; }
          .xrh-acct-list { display:flex; flex-direction:column; gap:8px; max-height:170px; overflow-y:auto; }
          .xrh-acct-row { display:flex; align-items:center; justify-content:space-between; padding:10px 12px; border:1px solid #e4e4e7; border-radius:10px; background:#fafafa; }
          .xrh-acct-row.is-active { border-color:#bfdbfe; background:#eff6ff; }
          .xrh-acct-name { font-size:13px; font-weight:600; display:flex; align-items:center; gap:6px; }
          .xrh-acct-user { font-size:12px; color:#71717a; }
          .xrh-acct-badge { font-size:10px; background:#2563eb; color:#fff; padding:1px 6px; border-radius:999px; }
          .xrh-acct-btns { display:flex; gap:6px; }
          .xrh-set-empty { padding:14px; border:1px dashed #d4d4d8; border-radius:10px; font-size:12px; color:#71717a; text-align:center; }
          .xrh-preset-row { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:6px; }
          .xrh-set-pill { padding:4px 10px; border-radius:999px; border:1px solid #e4e4e7; background:#fafafa; color:#3f3f46; font-size:11.5px; font-weight:500; cursor:pointer; }
          .xrh-set-pill:hover { background:#eff6ff; border-color:#93c5fd; color:#1d4ed8; }
          .xrh-set-pill.is-selected { background:#2563eb; border-color:#2563eb; color:#fff; }
          .xrh-hw-box { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border-radius:10px; background:#fafafa; border:1px solid #e4e4e7; margin-bottom:10px; }
          .xrh-hw-txt { font-size:12px; font-weight:500; color:#27272a; }
          .xrh-set-footer { margin-top:auto; padding-top:14px; display:flex; align-items:center; justify-content:space-between; border-top:1px solid #f4f4f5; }
          #xrh-set-status { font-size:12px; font-weight:500; }
        </style>
        <div class="xrh-set-dialog">
          <aside class="xrh-set-nav">
            <div class="xrh-set-nav-title">设置</div>
            <button class="xrh-set-tab ${activeTab === 'storage' ? 'is-active' : ''}" data-set-tab="storage" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>存储位置</button>
            <button class="xrh-set-tab ${activeTab === 'accounts' ? 'is-active' : ''}" data-set-tab="accounts" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>账号与自动登录</button>
            <button class="xrh-set-tab ${activeTab === 'appearance' ? 'is-active' : ''}" data-set-tab="appearance" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>外观与深色</button>
            <button class="xrh-set-tab ${activeTab === 'subtitle' ? 'is-active' : ''}" data-set-tab="subtitle" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 15h4M15 15h2M7 11h2M13 11h4"/></svg>字幕生成</button>
            <button class="xrh-set-tab ${activeTab === 'ai' ? 'is-active' : ''}" data-set-tab="ai" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>AI 模型配置</button>
            <button class="xrh-set-tab ${activeTab === 'usage' ? 'is-active' : ''}" data-set-tab="usage" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>用量统计</button>
            <button class="xrh-set-tab ${activeTab === 'logs' ? 'is-active' : ''}" data-set-tab="logs" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>错误日志</button>
            <button class="xrh-set-tab ${activeTab === 'tutorial' ? 'is-active' : ''}" data-set-tab="tutorial" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>教程</button>
            <button class="xrh-set-tab ${activeTab === 'sponsor' ? 'is-active' : ''}" data-set-tab="sponsor" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>赞赏支持</button>
          </aside>
          <section class="xrh-set-body">
            ${contentHtml}
            <div class="xrh-set-footer">
              <span id="xrh-set-status" style="color:${statusColor}">${escapeHtml(statusMsg)}</span>
              <button id="xrh-set-close" class="xrh-set-btn" type="button">关闭</button>
            </div>
          </section>
        </div>
      `;

      // Bind tab switch
      modal.querySelectorAll('[data-set-tab]').forEach((b) => {
        b.addEventListener('click', async () => {
          activeTab = b.dataset.setTab;
          statusMsg = '';
          if (activeTab === 'logs') {
            Promise.all([
              invoke('get_today_error_summary').then((r) => { logSummary = r; }).catch(() => {}),
              invoke('check_ffmpeg_status').then((r) => { ffmpegInfo = r; }).catch(() => {}),
            ]).then(() => { if (activeTab === 'logs') renderPanel(); });
          } else if (activeTab === 'usage') {
            Promise.all([
              invoke('get_ai_usage_stats').then((r) => { if (Array.isArray(r)) usageStats = r; }).catch(() => {}),
              invoke('get_ai_pricing_config').then((r) => { if (r?.text && r?.vision) pricingCfg = r; }).catch(() => {}),
            ]).then(() => { if (activeTab === 'usage') renderPanel(); });
          } else if (activeTab === 'tutorial') {
            const names = ['home.jpg', 'player.jpg', 'ai_extract.jpg', 'ppt_hub.jpg', 'ppt_filter.jpg'].filter((n) => !guideImgs[n]);
            if (names.length > 0) {
              Promise.all(
                names.map((n) => invoke('read_guide_image', { name: n }).then((url) => { guideImgs[n] = url; }).catch(() => {}))
              ).then(() => { if (activeTab === 'tutorial') renderPanel(); });
            }
          } else if (activeTab === 'sponsor') {
            if (!guideImgs['sponsor.png']) {
              invoke('read_guide_image', { name: 'sponsor.png' }).then((url) => { guideImgs['sponsor.png'] = url; if (activeTab === 'sponsor') renderPanel(); }).catch(() => {});
            }
          }
          renderPanel();
        });
      });
      modal.querySelector('#xrh-set-close')?.addEventListener('click', () => modal.remove());

      // Tutorial bindings
      modal.querySelector('#xrh-guide-replay')?.addEventListener('click', () => {
        modal.remove();
        if (typeof window.__xrhStartOnboarding === 'function') {
          window.__xrhStartOnboarding();
        } else {
          window.dispatchEvent(new CustomEvent('xrh-start-onboarding'));
          // If user clicked replay from a non-home page (e.g. player), navigate home & auto-trigger
          if (!window.location.href.includes('studentSelectCourse1')) {
            try { localStorage.removeItem('xrh_onboarding_v1_done'); } catch {}
            try { getInvoke()?.('set_onboarding_done', { done: false }).catch(() => {}); } catch {}
            window.location.href = TIMETABLE_URL;
          }
        }
      });
      modal.querySelectorAll('[data-guide-zoom]').forEach((img) => {
        img.addEventListener('click', () => {
          const url = guideImgs[img.dataset.guideZoom];
          if (!url) return;
          const lb = document.createElement('div');
          lb.className = 'xrh-alert-backdrop';
          lb.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(9,9,11,0.82);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:24px;cursor:zoom-out;';
          lb.innerHTML = `<img src="${url}" style="max-width:94vw;max-height:90vh;border-radius:10px;box-shadow:0 24px 60px rgba(0,0,0,0.45);" />`;
          const closeLb = () => { lb.remove(); window.removeEventListener('keydown', onEsc); };
          const onEsc = (ev) => { if (ev.key === 'Escape') closeLb(); };
          lb.addEventListener('click', closeLb);
          window.addEventListener('keydown', onEsc);
          document.body.appendChild(lb);
        });
      });

      // Usage & pricing bindings
      modal.querySelectorAll('[data-usage-range]').forEach((b) => {
        b.addEventListener('click', () => {
          usageRange = b.dataset.usageRange || 'all';
          renderPanel();
        });
      });
      modal.querySelector('#xrh-usage-clear')?.addEventListener('click', async () => {
        if (!window.confirm('确定清空本地全部 AI 用量统计记录吗？')) return;
        await invoke('clear_ai_usage_stats').catch(() => {});
        usageStats = [];
        statusMsg = '已清空用量统计';
        statusColor = '#059669';
        renderPanel();
      });
      const readPricingFromDom = () => {
        const readOne = (prefix, fallback) => {
          const cur = modal.querySelector(`#xrh-pr-${prefix}-cur`)?.value || fallback.currency || 'CNY';
          const pi = Number(modal.querySelector(`#xrh-pr-${prefix}-pi`)?.value ?? fallback.peak?.input ?? 0);
          const po = Number(modal.querySelector(`#xrh-pr-${prefix}-po`)?.value ?? fallback.peak?.output ?? 0);
          const pc = Number(modal.querySelector(`#xrh-pr-${prefix}-pc`)?.value ?? fallback.peak?.cached ?? 0);
          const offEn = Boolean(modal.querySelector(`#xrh-pr-${prefix}-off-en`)?.checked);
          const os = modal.querySelector(`#xrh-pr-${prefix}-os`)?.value || fallback.offPeakStart || '00:30';
          const oe = modal.querySelector(`#xrh-pr-${prefix}-oe`)?.value || fallback.offPeakEnd || '08:30';
          const oi = Number(modal.querySelector(`#xrh-pr-${prefix}-oi`)?.value ?? fallback.offPeak?.input ?? 0);
          const oo = Number(modal.querySelector(`#xrh-pr-${prefix}-oo`)?.value ?? fallback.offPeak?.output ?? 0);
          const oc = Number(modal.querySelector(`#xrh-pr-${prefix}-oc`)?.value ?? fallback.offPeak?.cached ?? 0);
          return { currency: cur, peak: { input: pi, output: po, cached: pc }, offPeakEnabled: offEn, offPeakStart: os, offPeakEnd: oe, offPeak: { input: oi, output: oo, cached: oc } };
        };
        const followVis = modal.querySelector('#xrh-pr-vision-follow')
          ? Boolean(modal.querySelector('#xrh-pr-vision-follow').checked)
          : (pricingCfg.visionFollowText !== false);
        return {
          visionFollowText: followVis,
          text: readOne('text', pricingCfg.text),
          vision: readOne('vision', pricingCfg.vision),
        };
      };
      modal.querySelector('#xrh-pr-vision-follow')?.addEventListener('change', () => {
        pricingCfg = readPricingFromDom();
        renderPanel();
      });
      ['text', 'vision'].forEach((prefix) => {
        modal.querySelector(`#xrh-pr-${prefix}-off-en`)?.addEventListener('change', () => {
          pricingCfg = readPricingFromDom();
          renderPanel();
        });
      });
      modal.querySelector('#xrh-pricing-save')?.addEventListener('click', async () => {
        pricingCfg = readPricingFromDom();
        try {
          await invoke('save_ai_pricing_config', { config: pricingCfg });
          statusMsg = '单价与峰谷计价配置已保存';
          statusColor = '#059669';
          renderPanel();
        } catch (e) {
          setMsg(`保存失败：${e}`, '#dc2626');
        }
      });

      // Logs & ffmpeg bindings
      modal.querySelector('#xrh-log-refresh')?.addEventListener('click', async () => {
        logSummary = await invoke('get_today_error_summary').catch(() => logSummary);
        renderPanel();
      });
      modal.querySelector('#xrh-log-copy')?.addEventListener('click', async () => {
        try {
          const sum = logSummary || (await invoke('get_today_error_summary'));
          await navigator.clipboard.writeText(sum.summaryText || '');
          setMsg('已复制今日错误摘要到剪贴板', '#059669');
        } catch (e) {
          setMsg(`复制失败：${e}`, '#dc2626');
        }
      });
      modal.querySelector('#xrh-log-open-dir')?.addEventListener('click', () => {
        invoke('open_logs_folder').catch((e) => setMsg(String(e), '#dc2626'));
      });
      modal.querySelector('#xrh-log-clear-old')?.addEventListener('click', async () => {
        try {
          const res = await invoke('clear_old_logs');
          setMsg(res?.message || '已清理旧日志', '#059669');
        } catch (e) {
          setMsg(String(e), '#dc2626');
        }
      });
      modal.querySelector('#xrh-ff-check')?.addEventListener('click', async (ev) => {
        const b = ev.currentTarget;
        b.disabled = true;
        b.textContent = '检测中…';
        setMsg('正在检测本机 ffmpeg…', '#1d4ed8');
        ffmpegInfo = await invoke('check_ffmpeg_status').catch(() => null);
        if (ffmpegInfo?.installed) {
          statusMsg = '已检测到 ffmpeg（已就绪，支持左右并排极速合成）';
          statusColor = '#059669';
        } else {
          statusMsg = '未检测到 ffmpeg，可点击「一键安装」';
          statusColor = '#dc2626';
        }
        renderPanel();
      });
      modal.querySelector('#xrh-ff-install')?.addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        setMsg('正在通过 winget 安装 ffmpeg，请稍候…', '#1d4ed8');
        try {
          const res = await invoke('install_ffmpeg');
          ffmpegInfo = await invoke('check_ffmpeg_status').catch(() => null);
          statusMsg = res?.message || 'ffmpeg 安装完成';
          statusColor = '#059669';
          renderPanel();
        } catch (e) {
          setMsg(String(e), '#dc2626');
        }
      });

      // Storage bindings
      modal.querySelector('#xrh-set-pick-dir')?.addEventListener('click', async () => {
        const picked = await invoke('pick_default_save_dir').catch(() => null);
        if (picked) {
          defaultDir = picked;
          statusMsg = '已更新全局默认保存位置';
          statusColor = '#166534';
          renderPanel();
        }
      });
      modal.querySelector('#xrh-set-open-dir')?.addEventListener('click', () => {
        if (defaultDir) invoke('open_folder', { path: defaultDir }).catch((e) => setMsg(String(e), '#b91c1c'));
      });
      modal.querySelector('#xrh-set-clear-dir')?.addEventListener('click', async () => {
        await invoke('set_default_save_dir', { dir: '' });
        defaultDir = '';
        statusMsg = '已清除默认保存位置';
        statusColor = '#475569';
        renderPanel();
      });
      modal.querySelector('#xrh-set-backup-export')?.addEventListener('click', async (ev) => {
        const b = ev.currentTarget;
        b.disabled = true;
        setMsg('正在打包备份应用数据…', '#1d4ed8');
        try {
          const res = await invoke('export_app_backup');
          if (res?.ok) setMsg(res.message || '备份成功', '#059669');
          else setMsg('', '#475569');
        } catch (e) {
          setMsg(`备份失败：${e}`, '#dc2626');
        } finally {
          b.disabled = false;
        }
      });
      modal.querySelector('#xrh-set-backup-import')?.addEventListener('click', async (ev) => {
        const b = ev.currentTarget;
        b.disabled = true;
        setMsg('正在从备份恢复数据…', '#1d4ed8');
        try {
          const res = await invoke('import_app_backup');
          if (res?.ok) {
            setMsg(`${res.message || '恢复成功'}（建议重启应用以确保全部配置生效）`, '#059669');
            window.dispatchEvent(new CustomEvent('xrh-backup-restored'));
          } else {
            setMsg('', '#475569');
          }
        } catch (e) {
          setMsg(`恢复失败：${e}`, '#dc2626');
        } finally {
          b.disabled = false;
        }
      });

      // Accounts bindings
      modal.querySelector('#xrh-acct-save')?.addEventListener('click', async () => {
        const label = modal.querySelector('#xrh-acct-label').value.trim();
        const username = modal.querySelector('#xrh-acct-user').value.trim();
        const password = modal.querySelector('#xrh-acct-pass').value;
        if (!username || !password) {
          setMsg('请输入学号和密码', '#b91c1c');
          return;
        }
        try {
          accountsResp = await invoke('save_account', {
            username,
            password,
            label: label || null,
            setActive: true,
          });
          statusMsg = `已加密保存账号：${username}（点「重新登录」或「保存并登录」才会实际登录）`;
          statusColor = '#166534';
          window.dispatchEvent(new CustomEvent('xrh-accounts-changed'));
          renderPanel();
        } catch (err) {
          setMsg(`保存失败：${err}`, '#b91c1c');
        }
      });
      modal.querySelector('#xrh-acct-save-login')?.addEventListener('click', async () => {
        const label = modal.querySelector('#xrh-acct-label').value.trim();
        const username = modal.querySelector('#xrh-acct-user').value.trim();
        const password = modal.querySelector('#xrh-acct-pass').value;
        if (!username || !password) {
          setMsg('请输入学号和密码', '#b91c1c');
          return;
        }
        setMsg('正在保存并跳转到统一身份认证登录…', '#1d4ed8');
        try {
          accountsResp = await invoke('save_account', {
            username,
            password,
            label: label || null,
            setActive: true,
          });
          const activeId = accountsResp?.activeId || username;
          await invoke('switch_account', { id: activeId });
          sessionStorage.removeItem('xrh_auto_login_tried');
          navigateNoReferrer(SSO_LOGIN_URL);
        } catch (err) {
          setMsg(`保存或登录失败：${err}`, '#b91c1c');
        }
      });
      modal.querySelectorAll('[data-relogin-acct]').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = b.dataset.reloginAcct;
          setMsg('正在清理会话并重新跳转登录…', '#1d4ed8');
          try {
            await invoke('switch_account', { id });
            sessionStorage.removeItem('xrh_auto_login_tried');
            navigateNoReferrer(SSO_LOGIN_URL);
          } catch (err) {
            setMsg(`重新登录失败：${err}`, '#b91c1c');
          }
        });
      });

      modal.querySelectorAll('[data-switch-acct]').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = b.dataset.switchAcct;
          setMsg('正在切换账号并跳转登录…', '#1d4ed8');
          try {
            await invoke('switch_account', { id });
            navigateNoReferrer(SSO_LOGIN_URL);
          } catch (err) {
            setMsg(`切换失败：${err}`, '#b91c1c');
          }
        });
      });

      modal.querySelectorAll('[data-edit-acct]').forEach((b) => {
        b.addEventListener('click', () => {
          editingAcctId = b.dataset.editAcct;
          statusMsg = '';
          renderPanel();
          const inp = modal.querySelector('#xrh-acct-edit-input');
          if (inp) {
            inp.focus();
            inp.select();
          }
        });
      });

      const commitAcctRename = async (id) => {
        const inp = modal.querySelector('#xrh-acct-edit-input');
        const nextLabel = (inp?.value || '').trim();
        if (!nextLabel) {
          setMsg('用户名不能为空', '#b91c1c');
          inp?.focus();
          return;
        }
        try {
          accountsResp = await invoke('rename_account', { id, label: nextLabel });
          editingAcctId = null;
          statusMsg = `已更新用户名：${nextLabel}`;
          statusColor = '#166534';
          window.dispatchEvent(new CustomEvent('xrh-accounts-changed'));
          renderPanel();
        } catch (err) {
          setMsg(`修改失败：${err}`, '#b91c1c');
        }
      };

      modal.querySelectorAll('[data-edit-acct-save]').forEach((b) => {
        b.addEventListener('click', () => commitAcctRename(b.dataset.editAcctSave));
      });

      modal.querySelectorAll('[data-edit-acct-cancel]').forEach((b) => {
        b.addEventListener('click', () => {
          editingAcctId = null;
          statusMsg = '';
          renderPanel();
        });
      });

      modal.querySelector('#xrh-acct-edit-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          commitAcctRename(editingAcctId);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          editingAcctId = null;
          statusMsg = '';
          renderPanel();
        }
      });

      modal.querySelectorAll('[data-del-acct]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (editingAcctId === b.dataset.delAcct) editingAcctId = null;
          accountsResp = await invoke('delete_account', { id: b.dataset.delAcct });
          statusMsg = '已删除该账号';
          statusColor = '#475569';
          window.dispatchEvent(new CustomEvent('xrh-accounts-changed'));
          renderPanel();
        });
      });

      // AI config bindings
      modal.querySelectorAll('[data-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          const [base, mdl] = b.dataset.preset.split('|');
          if (base || mdl) {
            aiCfg.baseUrl = base;
            aiCfg.model = mdl;
          } else if (savedAiSnapshot && savedAiSnapshot.baseUrl) {
            aiCfg.baseUrl = savedAiSnapshot.baseUrl;
            aiCfg.model = savedAiSnapshot.model || '';
          } else {
            aiCfg.baseUrl = '';
            aiCfg.model = '';
          }
          renderPanel();
        });
      });

      modal.querySelector('#xrh-ai-model-select')?.addEventListener('change', (e) => {
        const val = e.target.value;
        aiCfg.model = val;
        const inp = modal.querySelector('#xrh-ai-model');
        if (inp) inp.value = val;
      });

      modal.querySelector('#xrh-ai-key')?.addEventListener('input', (e) => {
        pendingAiApiKey = e.target.value;
      });

      modal.querySelector('#xrh-ai-fetch-models')?.addEventListener('click', async () => {
        const baseUrl = modal.querySelector('#xrh-ai-base').value.trim();
        const apiKey = modal.querySelector('#xrh-ai-key').value.trim();
        aiCfg.baseUrl = baseUrl;
        pendingAiApiKey = apiKey; // Preserve typed API key across renderPanel()!
        setMsg('正在获取模型列表…', '#1d4ed8');
        try {
          const list = await invoke('fetch_ai_models', {
            baseUrl,
            apiKey: apiKey || null,
          });
          fetchedModels = Array.isArray(list) ? list : [];
          if (fetchedModels.length > 0 && !aiCfg.model) {
            aiCfg.model = fetchedModels[0];
          }
          statusMsg = fetchedModels.length > 0 ? `已获取 ${fetchedModels.length} 个可用模型` : '接口未返回模型列表，请手动输入模型名';
          statusColor = fetchedModels.length > 0 ? '#166534' : '#b45309';
          renderPanel();
        } catch (err) {
          setMsg(`获取失败：${err}`, '#b91c1c');
        }
      });

      modal.querySelector('#xrh-ai-test')?.addEventListener('click', async () => {
        const baseUrl = modal.querySelector('#xrh-ai-base')?.value.trim() || '';
        const model = modal.querySelector('#xrh-ai-model')?.value.trim() || '';
        const apiKey = (modal.querySelector('#xrh-ai-key')?.value || pendingAiApiKey || '').trim();
        const concurrency = Number(modal.querySelector('#xrh-ai-concurrency')?.value || 3);
        const reasoningEffort = modal.querySelector('#xrh-ai-reasoning')?.value || 'default';
        if (!baseUrl || !model) {
          setMsg('请先填写 API Base URL 和模型名称', '#dc2626');
          return;
        }
        const btn = modal.querySelector('#xrh-ai-test');
        if (btn) btn.disabled = true;
        setMsg('正在测试连接…', '#1d4ed8');
        const t0 = performance.now();
        try {
          await invoke('save_ai_config', { baseUrl, model, apiKey: apiKey || null, concurrency, reasoningEffort });
          aiCfg.baseUrl = baseUrl;
          aiCfg.model = model;
          aiCfg.concurrency = concurrency;
          aiCfg.reasoningEffort = reasoningEffort;
          if (apiKey) aiCfg.hasApiKey = true;
          await invoke('run_ai_chat', {
            systemPrompt: 'Reply briefly.',
            userPrompt: 'ping',
            streamId: `test_${Date.now()}`,
          });
          const ms = Math.round(performance.now() - t0);
          setMsg(`连接成功 · 模型 ${model}（耗时 ${ms} ms）`, '#059669');
        } catch (err) {
          setMsg(`连接失败：${err}`, '#dc2626');
        } finally {
          if (btn) btn.disabled = false;
        }
      });

      modal.querySelectorAll('[data-ai-subtab]').forEach((b) => {
        b.addEventListener('click', () => {
          // Persist unsaved edits from the current subtab before switching
          const baseEl = modal.querySelector('#xrh-ai-base');
          const modelEl = modal.querySelector('#xrh-ai-model');
          const keyEl = modal.querySelector('#xrh-ai-key');
          const concEl = modal.querySelector('#xrh-ai-concurrency');
          const reasEl = modal.querySelector('#xrh-ai-reasoning');
          if (baseEl) aiCfg.baseUrl = baseEl.value.trim();
          if (modelEl) aiCfg.model = modelEl.value.trim();
          if (keyEl && keyEl.value) pendingAiApiKey = keyEl.value;
          if (concEl) aiCfg.concurrency = Number(concEl.value || 3);
          if (reasEl) aiCfg.reasoningEffort = reasEl.value || 'default';
          aiSubTab = b.dataset.aiSubtab || 'text';
          renderPanel();
        });
      });

      modal.querySelector('#xrh-vision-follow')?.addEventListener('change', (e) => {
        aiCfg.visionFollowText = Boolean(e.target.checked);
        renderPanel();
      });
      modal.querySelector('#xrh-vision-key')?.addEventListener('input', (e) => {
        pendingVisionApiKey = e.target.value;
      });
      modal.querySelector('#xrh-vision-base')?.addEventListener('input', (e) => {
        aiCfg.visionBaseUrl = e.target.value;
      });
      modal.querySelector('#xrh-vision-model')?.addEventListener('input', (e) => {
        aiCfg.visionModel = e.target.value;
      });

      modal.querySelector('#xrh-ai-save')?.addEventListener('click', async () => {
        const baseUrl = modal.querySelector('#xrh-ai-base')?.value?.trim() ?? (aiCfg.baseUrl || '');
        const model = modal.querySelector('#xrh-ai-model')?.value?.trim() ?? (aiCfg.model || '');
        const apiKey = (modal.querySelector('#xrh-ai-key')?.value || pendingAiApiKey || '').trim();
        const concurrency = Number(modal.querySelector('#xrh-ai-concurrency')?.value ?? aiCfg.concurrency ?? 3);
        const reasoningEffort = modal.querySelector('#xrh-ai-reasoning')?.value ?? aiCfg.reasoningEffort ?? 'default';
        const visionFollowText = aiCfg.visionFollowText !== false;
        const visionBaseUrl = modal.querySelector('#xrh-vision-base')?.value?.trim() ?? (aiCfg.visionBaseUrl || '');
        const visionModel = modal.querySelector('#xrh-vision-model')?.value?.trim() ?? (aiCfg.visionModel || '');
        const visionApiKey = (modal.querySelector('#xrh-vision-key')?.value || pendingVisionApiKey || '').trim();
        try {
          await invoke('save_ai_config', {
            baseUrl,
            model,
            apiKey: apiKey || null,
            concurrency,
            reasoningEffort,
            visionFollowText,
            visionBaseUrl,
            visionModel,
            visionApiKey: visionApiKey || null,
          });
          pendingAiApiKey = '';
          pendingVisionApiKey = '';
          aiCfg = await invoke('get_ai_config');
          savedAiSnapshot = { baseUrl: aiCfg.baseUrl, model: aiCfg.model };
          statusMsg = 'AI 模型配置已保存';
          statusColor = '#166534';
          renderPanel();
        } catch (err) {
          setMsg(`保存失败：${err}`, '#b91c1c');
        }
      });

      // Subtitle settings tab bindings (independent from AI config)
      modal.querySelectorAll('[data-sub-mode]').forEach((b) => {
        b.addEventListener('click', () => {
          subCfg.mode = b.dataset.subMode;
          renderPanel();
        });
      });
      modal.querySelectorAll('[data-sub-preset]').forEach((b) => {
        b.addEventListener('click', () => {
          const [u, m] = b.dataset.subPreset.split('|');
          const baseEl = modal.querySelector('#xrh-sub-cloud-base');
          const modelEl = modal.querySelector('#xrh-sub-cloud-model');
          if (baseEl) baseEl.value = u || '';
          if (modelEl) modelEl.value = m || '';
        });
      });
      modal.querySelector('#xrh-sub-detect-hw')?.addEventListener('click', async () => {
        hwLoading = true;
        renderPanel();
        try {
          hwInfo = await invoke('detect_local_hardware');
          setMsg('设备检测完成', '#166534');
        } catch (err) {
          setMsg(`检测失败：${err}`, '#b91c1c');
        } finally {
          hwLoading = false;
          renderPanel();
        }
      });
      modal.querySelector('#xrh-sub-save')?.addEventListener('click', async () => {
        const localModelEl = modal.querySelector('#xrh-sub-local-model');
        const cloudBaseEl = modal.querySelector('#xrh-sub-cloud-base');
        const cloudModelEl = modal.querySelector('#xrh-sub-cloud-model');
        const cloudKeyEl = modal.querySelector('#xrh-sub-cloud-key');
        const localModel = localModelEl ? localModelEl.value : subCfg.localModel;
        const cloudBaseUrl = cloudBaseEl ? cloudBaseEl.value.trim() : subCfg.cloudBaseUrl;
        const cloudModel = cloudModelEl ? cloudModelEl.value.trim() : subCfg.cloudModel;
        const cloudApiKey = cloudKeyEl ? cloudKeyEl.value.trim() : '';
        try {
          await invoke('save_subtitle_config', {
            mode: subCfg.mode,
            localEngine: 'auto',
            localModel,
            cloudBaseUrl,
            cloudModel,
            cloudApiKey: cloudApiKey || null,
          });
          subCfg = await invoke('get_subtitle_config');
          statusMsg = '字幕生成设置已保存';
          statusColor = '#166534';
          renderPanel();
        } catch (err) {
          setMsg(`保存失败：${err}`, '#b91c1c');
        }
      });
      modal.querySelector('#xrh-sub-local-model')?.addEventListener('change', (e) => {
        subCfg.localModel = e.target.value;
        renderPanel();
      });
      modal.querySelector('#xrh-sub-mirror')?.addEventListener('change', (e) => {
        useMirror = Boolean(e.target.checked);
      });
      modal.querySelector('#xrh-sub-refresh-env')?.addEventListener('click', async () => {
        envInfo = await invoke('get_subtitle_env_status').catch(() => envInfo);
        renderPanel();
      });
      modal.querySelector('#xrh-sub-install-fw')?.addEventListener('click', async () => {
        envBusy = true;
        envProgressMsg = '正在应用内安装 faster-whisper…';
        renderPanel();
        const listen = window.__TAURI__?.event?.listen;
        let unlisten = null;
        if (listen) {
          try {
            unlisten = await listen('subtitle-setup-progress', (ev) => {
              envProgressMsg = ev?.payload?.message || envProgressMsg;
              const el = modal.querySelector('#xrh-sub-env-prog');
              if (el) el.textContent = envProgressMsg;
            });
          } catch {}
        }
        try {
          await invoke('install_subtitle_deps');
          envInfo = await invoke('get_subtitle_env_status');
          envProgressMsg = '';
          setMsg('faster-whisper 安装完成', '#166534');
        } catch (err) {
          envProgressMsg = '';
          setMsg(`安装失败：${err}`, '#b91c1c');
        } finally {
          envBusy = false;
          if (typeof unlisten === 'function') unlisten();
          renderPanel();
        }
      });
      modal.querySelector('#xrh-sub-install-cuda')?.addEventListener('click', async () => {
        envBusy = true;
        envProgressMsg = '正在应用内补齐 CUDA 12 加速库（cuBLAS / cuDNN）…';
        renderPanel();
        const listen = window.__TAURI__?.event?.listen;
        let unlisten = null;
        if (listen) {
          try {
            unlisten = await listen('subtitle-setup-progress', (ev) => {
              envProgressMsg = ev?.payload?.message || envProgressMsg;
              const el = modal.querySelector('#xrh-sub-env-prog');
              if (el) el.textContent = envProgressMsg;
            });
          } catch {}
        }
        try {
          await invoke('install_cuda_libs');
          envInfo = await invoke('get_subtitle_env_status');
          envProgressMsg = '';
          setMsg('CUDA 12 加速库补齐完成', '#166534');
        } catch (err) {
          envProgressMsg = '';
          setMsg(`补齐失败：${err}`, '#b91c1c');
        } finally {
          envBusy = false;
          if (typeof unlisten === 'function') unlisten();
          renderPanel();
        }
      });
      modal.querySelector('#xrh-sub-dl-model')?.addEventListener('click', async () => {
        const targetModel =
          subCfg.localModel && subCfg.localModel !== 'auto'
            ? subCfg.localModel
            : hwInfo?.recommendedModel || 'small';
        envBusy = true;
        envProgressMsg = `正在下载模型 ${targetModel}…`;
        renderPanel();
        const listen = window.__TAURI__?.event?.listen;
        let unlisten = null;
        if (listen) {
          try {
            unlisten = await listen('subtitle-setup-progress', (ev) => {
              envProgressMsg = ev?.payload?.message || envProgressMsg;
              const el = modal.querySelector('#xrh-sub-env-prog');
              if (el) el.textContent = envProgressMsg;
            });
          } catch {}
        }
        try {
          await invoke('download_subtitle_model', { model: targetModel, useMirror });
          envInfo = await invoke('get_subtitle_env_status');
          envProgressMsg = '';
          setMsg(`模型 ${targetModel} 下载完成`, '#166534');
        } catch (err) {
          envProgressMsg = '';
          setMsg(`下载失败：${err}`, '#b91c1c');
        } finally {
          envBusy = false;
          if (typeof unlisten === 'function') unlisten();
          renderPanel();
        }
      });
      // Appearance bindings
      modal.querySelector('#xrh-ap-mode')?.addEventListener('click', () => {
        const next = readTheme() === 'dark' ? 'light' : 'dark';
        setTheme(next);
        statusMsg = next === 'dark' ? '已切换到深色模式' : '已切换到浅色模式';
        statusColor = '#059669';
        renderPanel();
      });
      const bindApNum = (id, key, valId) => {
        const el = modal.querySelector('#' + id);
        const out = modal.querySelector('#' + valId);
        el?.addEventListener('input', () => {
          const cfg = readAppearance();
          cfg[key] = Number(el.value);
          saveAppearance(cfg);
          applyAppearance();
          if (out) out.textContent = Number(cfg[key]).toFixed(2);
        });
      };
      bindApNum('xrh-ap-b', 'b', 'xrh-ap-b-val');
      bindApNum('xrh-ap-c', 'c', 'xrh-ap-c-val');
      bindApNum('xrh-ap-s', 's', 'xrh-ap-s-val');
      modal.querySelector('#xrh-ap-bg')?.addEventListener('input', (e) => {
        const cfg = readAppearance();
        cfg.bg = e.target.value;
        saveAppearance(cfg);
        applyAppearance();
      });
      modal.querySelector('#xrh-ap-bar')?.addEventListener('change', (e) => {
        const cfg = readAppearance();
        cfg.bar = e.target.value;
        saveAppearance(cfg);
        applyAppearance();
      });
      modal.querySelector('#xrh-ap-reset')?.addEventListener('click', () => {
        resetAppearance();
        statusMsg = '已恢复默认深色参数';
        statusColor = '#059669';
        renderPanel();
      });
      if (activeTab === 'subtitle' && !hwInfo && !hwLoading && subCfg.mode !== 'cloud') {
        hwLoading = true;
        invoke('detect_local_hardware')
          .then((info) => { hwInfo = info; })
          .catch(() => {})
          .finally(() => { hwLoading = false; if (activeTab === 'subtitle' && modal.isConnected) renderPanel(); });
      }
      if (activeTab === 'subtitle' && !envInfo && subCfg.mode !== 'cloud') {
        invoke('get_subtitle_env_status')
          .then((info) => { envInfo = info; if (activeTab === 'subtitle' && modal.isConnected) renderPanel(); })
          .catch(() => {});
      }
    }

    (document.getElementById('xrh-root') || document.body).appendChild(modal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.remove();
    });
    renderPanel();
  }

