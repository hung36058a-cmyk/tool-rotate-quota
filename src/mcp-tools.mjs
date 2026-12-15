import { isCliProvider } from './adapters/index.mjs';
import { openMiniDashboardWindow, focusMiniDashboardWindow } from './window-launcher.mjs';

const TIER_LABELS = {
  fast: 'Nhẹ',
  balanced: 'Vừa',
  heavy: 'Nặng',
};

export const MCP_TOOLS = [
  {
    name: 'router_sync_context',
    description: 'Khi người dùng yêu cầu đồng bộ trí nhớ, lưu tóm tắt của cuộc chat này vào Quota Router trên máy. Chỉ gồm mục tiêu, sở thích liên quan, quyết định và việc đang làm. Không gửi bí mật hay lịch sử không liên quan. In nguyên mã [QR:...] nhận được vào chat.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Tên ngắn cho cuộc chat.' },
        thread_id: { type: 'string', description: 'Chỉ dùng 16 ký tự hex trong mã [QR:...] của chính cuộc chat này. Bỏ trống để tạo mới.' },
        context_summary: { type: 'string', minLength: 1, maxLength: 2000 },
      },
      required: ['context_summary'],
    },
  },
  {
    name: 'router_think',
    description:
      'Gửi yêu cầu suy nghĩ, phân tích, viết bài, dịch thuật hoặc viết code sang kho API bên thứ 3 & CLI ngoài theo thứ tự ưu tiên (tiết kiệm tối đa hạn mức tài khoản Claude chính). Tự động chọn model phù hợp độ khó (fast/balanced/heavy), xoay key và chuyển hãng mượt mà nếu hết hạn mức.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Câu hỏi hoặc yêu cầu cụ thể cần AI bên ngoài xử lý.',
        },
        complexity: {
          type: 'string',
          enum: ['fast', 'balanced', 'heavy'],
          description:
            'Mức độ khó của câu hỏi để Router tự chọn model phù hợp trên cùng 1 key: fast = câu hỏi nhanh/dịch/tóm tắt (Haiku/Flash/mini); balanced = chat/viết bài/code thông thường (Sonnet/DeepSeek/GPT-4o); heavy = suy luận sâu/debug khó/kiến trúc hệ thống (Opus/Pro/Reasoner).',
        },
        context_summary: {
          type: 'string',
          description:
            'Tóm tắt ngắn gọn trí nhớ/ngữ cảnh liên quan từ cuộc hội thoại hiện tại để AI ngoài hiểu mạch trò chuyện.',
        },
        system_instruction: {
          type: 'string',
          description: 'Hướng dẫn vai trò hoặc định dạng đầu ra mong muốn (tuỳ chọn).',
        },
        provider_id: {
          type: 'string',
          description: 'ID nhà cung cấp cụ thể nếu người dùng chỉ định đích danh cho lượt này (tuỳ chọn).',
        },
        model: {
          type: 'string',
          description: 'Tên model cụ thể nếu người dùng chỉ định đích danh cho lượt này (tuỳ chọn).',
        },
        force_full_output: {
          type: 'boolean',
          description: 'Bắt buộc trả toàn bộ văn bản về chat ngay cả khi đang bật chế độ Tiết kiệm quota.',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'router_parallel',
    description:
      'Chạy SONG SONG từ 2 đến 5 tác vụ/agent cùng lúc trên nhiều API key hoặc nhiều nhà cung cấp khác nhau (ví dụ: Agent 1 phân tích, Agent 2 viết code/phản biện) rồi trả toàn bộ kết quả về cho Claude tổng hợp.',
    inputSchema: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          description: 'Danh sách các tác vụ chạy song song.',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Tên ngắn cho agent (vd: Agent Phân tích, Agent Code).' },
              prompt: { type: 'string', description: 'Yêu cầu chi tiết cho agent này.' },
              complexity: { type: 'string', enum: ['fast', 'balanced', 'heavy'] },
              system: { type: 'string', description: 'Vai trò riêng cho agent này (tuỳ chọn).' },
              provider_id: { type: 'string', description: 'Chỉ định nhà cung cấp riêng cho agent này (tuỳ chọn).' },
              model: { type: 'string', description: 'Chỉ định model riêng cho agent này (tuỳ chọn).' },
            },
            required: ['prompt'],
          },
        },
        shared_context: {
          type: 'string',
          description: 'Ngữ cảnh chung chia sẻ cho tất cả các agent song song (tuỳ chọn).',
        },
      },
      required: ['tasks'],
    },
  },
  {
    name: 'router_status',
    description:
      'Kiểm tra trạng thái hiện tại của AI Quota Router: đang dùng nhà cung cấp/model/key nào, chế độ Auto/Manual/Claude chính, mức độ model và đường dẫn Dashboard.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'router_switch',
    description:
      'Đổi chế độ định tuyến, đổi mức độ model (fast/balanced/heavy/auto), hoặc ghim đích danh 1 nhà cung cấp/model ngay giữa cuộc trò chuyện.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['auto', 'manual', 'claude_main'],
          description: 'auto = tự động theo thứ tự ưu tiên; manual = ghim 1 nhà cung cấp/model; claude_main = dùng Claude chính trực tiếp.',
        },
        tier_mode: {
          type: 'string',
          enum: ['auto', 'fast', 'balanced', 'heavy'],
          description: 'auto = tự chọn model theo độ khó; fast = ép model Nhẹ; balanced = ép model Vừa; heavy = ép model Nặng.',
        },
        provider_id: {
          type: 'string',
          description: 'ID hoặc một phần tên nhà cung cấp cần ghim khi mode = manual.',
        },
        model: {
          type: 'string',
          description: 'Tên model cụ thể cần ghim trên nhà cung cấp đó (vd: claude-opus-4-6, gemini-2.5-pro).',
        },
        output_mode: {
          type: 'string',
          enum: ['full', 'economy'],
          description: 'full = trả toàn bộ text về Claude; economy = lưu bài dài ra Dashboard và chỉ trả tóm tắt ngắn về Claude.',
        },
      },
    },
  },
  {
    name: 'router_read_output',
    description:
      'Đọc lại toàn bộ nội dung bài viết dài đã được lưu trên Dashboard khi chạy ở chế độ Tiết kiệm (economy).',
    inputSchema: {
      type: 'object',
      properties: {
        output_id: {
          type: 'string',
          description: 'Mã output_id trả về từ lần gọi router_think trước đó.',
        },
      },
      required: ['output_id'],
    },
  },
  {
    name: 'router_open_dashboard',
    description:
      'Mở hoặc kéo cửa sổ Mini Widget điều khiển AI Quota Router lên trước màn hình để người dùng chọn model và xem quota.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

function formatSourceLine(result) {
  const sec = (result.latencyMs / 1000).toFixed(1);
  const tierTxt = result.tier ? ` · Mức ${TIER_LABELS[result.tier] || result.tier}` : '';
  const failoverNote = result.failoverCount > 0 ? ` · đã tự nhảy qua ${result.failoverCount} nguồn lỗi` : '';
  return `⚡ [Quota: ${result.provider.name} (${result.keyEntry.label}) | Model: ${result.model}${tierTxt} | ${sec}s${failoverNote}]`;
}

export async function executeMcpTool(name, args = {}, { router, configStore, state, memory }) {
  const cfg = configStore.get();
  const dashboardUrl = `http://${cfg.server.host}:${cfg.server.port}`;

  if (name === 'router_sync_context') {
    try {
      const id = memory.importClaude(args);
      return { content: [{ type: 'text', text: '[QR:' + id + '] Đã lưu ngữ cảnh vào bộ nhớ router trên máy.' }] };
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: err.message }] };
    }
  }

  if (name === 'router_open_dashboard') {
    if (state.hasMiniWindowOpen()) {
      focusMiniDashboardWindow();
      return {
        content: [{ type: 'text', text: `Đã kéo cửa sổ Mini Widget Quota Router lên phía trước (${dashboardUrl}).` }],
      };
    }
    openMiniDashboardWindow(dashboardUrl);
    return {
      content: [{ type: 'text', text: `Đã mở cửa sổ Mini Widget Quota Router (${dashboardUrl}).` }],
    };
  }

  if (name === 'router_status') {
    const snap = state.getSnapshot();
    const lines = [
      `Dashboard: ${dashboardUrl}`,
      `Chế độ điều phối: ${cfg.routing.mode}${cfg.routing.mode === 'manual' ? ` (Ghim: ${cfg.routing.pinnedProviderId || 'chưa chọn'}${cfg.routing.pinnedModel ? ` / ${cfg.routing.pinnedModel}` : ''})` : ''}`,
      `Mức độ Model: ${cfg.routing.tierMode === 'auto' ? 'Tự động theo độ khó (Nhẹ/Vừa/Nặng)' : TIER_LABELS[cfg.routing.tierMode] || cfg.routing.tierMode}`,
      `Chế độ trả kết quả: ${cfg.routing.outputMode === 'economy' ? 'Tiết kiệm quota Claude' : 'Đầy đủ'}`,
      `Nguồn vừa chạy: ${snap.lastActive ? `${snap.lastActive.providerName} (${snap.lastActive.model} · ${snap.lastActive.keyLabel})` : 'Chưa có'}`,
      `Thống kê: ${snap.stats.externalHandled} lượt dùng nguồn ngoài | ${snap.stats.mainFallbackHandled} lượt dùng fallback chính | ${snap.stats.failoverCount} lần tự nhảy quota.`,
      '',
      'Danh sách nguồn quota:',
    ];
    for (const p of snap.config.providers) {
      const enabledKeys = p.apiKeys.filter((k) => k.enabled && k.hasKey).length;
      const keySummary = isCliProvider(p.type) ? 'CLI / Harness' : `${enabledKeys}/${p.apiKeys.length} keys`;
      const tierModels = p.models
        ? `Nhẹ:${p.models.fast || '-'} / Vừa:${p.models.balanced || '-'} / Nặng:${p.models.heavy || '-'}`
        : p.model || p.type;
      lines.push(
        `- [${p.priority}] ${p.name} (id: ${p.id}) | ${p.enabled ? 'BẬT' : 'TẮT'} | ${keySummary} | ${tierModels}${p.isMainFallback ? ' [DỰ PHÒNG CUỐI]' : ''}`
      );
    }
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  if (name === 'router_switch') {
    if (cfg.routing.mode === 'manual' && !cfg.routing.fallbackOnPinnedError) {
      return { isError: true, content: [{ type: 'text', text: 'Nguồn đang khóa. Đổi model hoặc bỏ khóa trong popup.' }] };
    }
    const patch = {};
    if (args.mode && ['auto', 'manual', 'claude_main'].includes(args.mode)) {
      patch.mode = args.mode;
    }
    if (args.tier_mode && ['auto', 'fast', 'balanced', 'heavy'].includes(args.tier_mode)) {
      patch.tierMode = args.tier_mode;
    }
    if (args.output_mode && ['full', 'economy'].includes(args.output_mode)) {
      patch.outputMode = args.output_mode;
    }
    if (args.provider_id) {
      const needle = String(args.provider_id).toLowerCase();
      const found = cfg.providers.find(
        (p) => p.id.toLowerCase() === needle || p.name.toLowerCase().includes(needle)
      );
      if (!found) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Không tìm thấy nguồn khớp với "${args.provider_id}". Các ID hiện có: ${cfg.providers.map((p) => p.id).join(', ')}`,
            },
          ],
        };
      }
      patch.pinnedProviderId = found.id;
      patch.pinnedModel = args.model ? String(args.model).trim() : '';
      if (!patch.mode) patch.mode = 'manual';
    } else if (args.model) {
      patch.pinnedModel = String(args.model).trim();
    }

    const updated = configStore.updateRouting(patch);
    state.broadcast('config_updated', { config: configStore.getSanitized() });
    return {
      content: [
        {
          type: 'text',
          text: `Đã đổi ngay lập tức!\n- Chế độ: ${updated.routing.mode}\n- Mức model: ${updated.routing.tierMode}\n- Nguồn ghim: ${updated.routing.pinnedProviderId || '(tự động)'}${updated.routing.pinnedModel ? ` · Model: ${updated.routing.pinnedModel}` : ''}\n- Trả kết quả: ${updated.routing.outputMode}`,
        },
      ],
    };
  }

  if (name === 'router_read_output') {
    const out = state.getSavedOutput(String(args.output_id || ''));
    if (!out) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Không tìm thấy output với mã "${args.output_id}".` }],
      };
    }
    return { content: [{ type: 'text', text: out.text }] };
  }

  if (name === 'router_think') {
    const prompt = String(args.prompt || '').trim();
    if (!prompt) {
      return { isError: true, content: [{ type: 'text', text: 'Thiếu tham số prompt.' }] };
    }
    const userContent = args.context_summary
      ? `Ngữ cảnh từ trí nhớ cuộc hội thoại:\n${args.context_summary}\n\nYêu cầu hiện tại:\n${prompt}`
      : prompt;

    const result = await router.execute(
      {
        system: args.system_instruction || '',
        messages: [{ role: 'user', content: userContent }],
        maxTokens: 8192,
      },
      {
        source: 'mcp',
        label: 'Claude Desktop',
        promptPreview: prompt,
        preferredProviderId: args.provider_id || '',
        preferredModel: args.model || '',
        complexity: args.complexity || '',
        allowClaudeMainSignal: true,
      }
    ).catch(err => ({ error: err.message }));

    if (result.error) {
      return { isError: true, content: [{ type: 'text', text: 'Router thất bại. Chỉ báo lỗi, không tự trả lời bằng Claude chính. ' + result.error }] };
    }
    if (result.useClaudeMain) {
      return {
        content: [
          {
            type: 'text',
            text: `[USE_CLAUDE_MAIN]\nLý do: ${result.reason}\n\nHướng dẫn cho Claude: Hãy tự trả lời trực tiếp câu hỏi của người dùng bằng trí tuệ và hạn mức của chính bạn ngay bây giờ (ghi rõ 1 dòng ở đầu: "🧠 [Quota: Claude Desktop chính]").`,
          },
        ],
      };
    }

    const sourceLine = cfg.routing.showSourceBadge ? `${formatSourceLine(result)}\n\n` : '';
    const isEconomy =
      cfg.routing.outputMode === 'economy' &&
      !args.force_full_output &&
      result.text.length > cfg.routing.economyCharThreshold;

    if (isEconomy) {
      const saved = state.saveOutput({
        title: prompt.slice(0, 90),
        providerName: result.provider.name,
        model: result.model,
        keyLabel: result.keyEntry.label,
        text: result.text,
      });
      const preview = result.text.slice(0, 900);
      return {
        content: [
          {
            type: 'text',
            text: `${sourceLine}[CHẾ ĐỘ TIẾT KIỆM QUOTA CLAUDE]\nToàn bộ kết quả (${saved.charCount} ký tự) đã lưu trên Mini Widget (${dashboardUrl}) và file:\n${saved.filePath}\nMã đọc lại: ${saved.id}\n\nTrích đoạn đầu để giữ trí nhớ:\n${preview}\n... (đã rút gọn ${saved.charCount - preview.length} ký tự — xem bản đầy đủ trên Widget hoặc gọi router_read_output với mã ${saved.id})`,
          },
        ],
      };
    }

    return {
      content: [{ type: 'text', text: `${sourceLine}${result.text}` }],
    };
  }

  if (name === 'router_parallel') {
    const rawTasks = Array.isArray(args.tasks) ? args.tasks.slice(0, 5) : [];
    if (rawTasks.length === 0) {
      return { isError: true, content: [{ type: 'text', text: 'Cần ít nhất 1 tác vụ trong tasks.' }] };
    }
    const prepared = rawTasks.map((t, idx) => ({
      label: t.label || `Agent #${idx + 1}`,
      system: t.system || '',
      providerId: t.provider_id || '',
      model: t.model || '',
      complexity: t.complexity || '',
      prompt: args.shared_context
        ? `Ngữ cảnh chung:\n${args.shared_context}\n\nNhiệm vụ của bạn:\n${t.prompt}`
        : t.prompt,
    }));

    const results = await router.executeParallel(prepared, {
      source: 'mcp-parallel',
      allowClaudeMainSignal: true,
    });

    const blocks = results.map((r) => {
      if (!r.ok) return `### ${r.label} [LỖI]\n${r.error}`;
      if (r.useClaudeMain) return `### ${r.label} [USE_CLAUDE_MAIN]\n${r.reason}`;
      const badge = cfg.routing.showSourceBadge ? `${formatSourceLine(r)}\n` : '';
      return `### ${r.label}\n${badge}${r.text}`;
    });

    return {
      content: [
        {
          type: 'text',
          text: `Đã hoàn tất chạy song song ${results.length} agent:\n\n${blocks.join('\n\n---\n\n')}`,
        },
      ],
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Tool không tồn tại: ${name}` }],
  };
}
