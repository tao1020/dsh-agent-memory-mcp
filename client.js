window.__ModuleLoader__.load({
  id: '@local/agent-memory-mcp',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const CSS = `
      .am-root{--am-accent:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary-bluish,#6f5bd3));--am-bg:var(--dsw-alias-bg-base,light-dark(#fff,#17181d));--am-card:var(--dsw-specific-menu,var(--dsw-alias-bg-base,light-dark(#f7f7fa,#202128)));--am-line:var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,light-dark(#e4e4ec,#34353d)));--am-text:var(--dsw-alias-label-primary,light-dark(#1f2329,#f1f2f5));--am-muted:var(--dsw-alias-label-tertiary,light-dark(#6b7280,#a2a6b1));color-scheme:light dark;box-sizing:border-box;max-width:1060px;max-height:calc(100vh - 96px);margin:0 auto;padding:22px 24px 44px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--am-muted) 42%,transparent) transparent;color:var(--am-text);font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      .am-root::-webkit-scrollbar{width:10px}
      .am-root::-webkit-scrollbar-track{background:transparent}
      .am-root::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--am-muted) 38%,transparent);border:2px solid transparent;border-radius:999px;background-clip:padding-box}
      .am-root::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--am-muted) 58%,transparent);background-clip:padding-box}
      .am-side-icon{flex:none;color:var(--am-accent)}
      .am-hero{position:relative;overflow:hidden;border:1px solid var(--am-line);border-radius:18px;padding:20px 22px;background:linear-gradient(135deg,color-mix(in srgb,var(--am-accent) 13%,transparent),transparent 62%),var(--am-card)}
      .am-hero:after{content:"";position:absolute;right:-46px;top:-56px;width:180px;height:180px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--am-accent) 26%,transparent),transparent 68%);pointer-events:none}
      .am-kicker{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--am-muted);font-weight:700}
      .am-title{font-size:22px;line-height:1.2;margin:6px 0 5px;font-weight:750;letter-spacing:-.02em}
      .am-sub{color:var(--am-muted);max-width:720px}
      .am-badges{display:flex;flex-wrap:wrap;gap:7px;margin-top:14px}
      .am-badge{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--am-line);background:color-mix(in srgb,var(--am-bg) 72%,transparent);border-radius:999px;padding:4px 10px;font-size:11.5px;color:var(--am-muted)}
      .am-badge[data-on="true"]{border-color:color-mix(in srgb,var(--am-accent) 42%,var(--am-line));color:var(--am-text)}
      .am-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-caption,#b8b8c2);flex:none}
      .am-dot[data-on="true"]{background:var(--dsw-alias-state-success-primary,#22a06b);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary,#22a06b) 18%,transparent)}
      .am-tabs{display:flex;gap:4px;flex-wrap:wrap;margin:18px 0 14px;border-bottom:1px solid var(--am-line);padding-bottom:9px}
      .am-tab{appearance:none;border:0;background:transparent;color:var(--am-muted);padding:7px 12px;border-radius:9px;cursor:pointer;font:inherit;font-weight:600}
      .am-tab:hover{background:color-mix(in srgb,var(--am-accent) 8%,transparent);color:var(--am-text)}
      .am-tab[data-active="true"]{background:color-mix(in srgb,var(--am-accent) 14%,transparent);color:var(--am-text)}
      .am-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
      .am-grid.two{grid-template-columns:repeat(2,minmax(0,1fr))}
      .am-card{border:1px solid var(--am-line);background:var(--am-card);border-radius:13px;padding:14px}
      .am-stat-label{font-size:11.5px;color:var(--am-muted);display:flex;align-items:center;gap:6px}
      .am-stat-value{font-size:22px;font-weight:750;letter-spacing:-.02em;margin-top:5px;font-variant-numeric:tabular-nums}
      .am-stat-note{font-size:11px;color:var(--am-muted);margin-top:3px}
      .am-section{margin-top:14px}
      .am-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:9px}
      .am-section-title{font-size:13px;font-weight:700}
      .am-section-desc{font-size:11.5px;color:var(--am-muted);margin-top:2px}
      .am-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:9px 0;border-top:1px solid color-mix(in srgb,var(--am-line) 70%,transparent)}
      .am-row:first-child{border-top:0;padding-top:0}
      .am-row-main{min-width:0}
      .am-row-title{font-weight:600}
      .am-row-desc{font-size:11.5px;color:var(--am-muted);margin-top:1px;overflow-wrap:anywhere}
      .am-label{display:block;font-size:11.5px;color:var(--am-muted);margin-bottom:4px;font-weight:600}
      .am-input,.am-select{width:100%;box-sizing:border-box;border:1px solid var(--am-line);background:var(--am-bg);color:var(--am-text);border-radius:8px;padding:7px 9px;font:inherit;outline:none}
      .am-input:focus,.am-select:focus{border-color:var(--am-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--am-accent) 16%,transparent)}
      .am-field{margin-bottom:10px}
      .am-btn{appearance:none;border:1px solid var(--am-line);background:var(--am-bg);color:var(--am-text);border-radius:8px;padding:7px 11px;font:inherit;font-weight:600;cursor:pointer;white-space:nowrap}
      .am-btn:hover{border-color:color-mix(in srgb,var(--am-accent) 50%,var(--am-line))}
      .am-btn:disabled{opacity:.5;cursor:not-allowed}
      .am-btn.primary{background:var(--am-accent);border-color:var(--am-accent);color:var(--dsw-alias-label-on-color,#fff)}
      .am-btn.ghost{background:transparent}
      .am-btn.danger{color:var(--dsw-alias-state-error-primary,#c0392b);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 35%,var(--am-line))}
      .am-actions{display:flex;gap:7px;flex-wrap:wrap;align-items:center}
      .am-toggle{position:relative;width:40px;height:22px;border-radius:999px;border:1px solid var(--am-line);background:var(--dsw-alias-border-l3,#c9c9d2);cursor:pointer;flex:none;transition:background .16s}
      .am-toggle[data-on="true"]{background:var(--am-accent);border-color:var(--am-accent)}
      .am-toggle:after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-specific-input-major,#fff);transition:transform .16s;box-shadow:0 1px 2px rgba(0,0,0,.2)}
      .am-toggle[data-on="true"]:after{transform:translateX(18px)}
      .am-bar{height:8px;border-radius:999px;background:color-mix(in srgb,var(--am-line) 72%,transparent);overflow:hidden;display:flex;margin:9px 0 7px}
      .am-bar span{display:block;height:100%}
      .am-bar .p{background:var(--dsw-alias-state-warning-primary,#d98b2b)}.am-bar .j{background:var(--am-accent)}
      .am-legend{display:flex;gap:14px;font-size:11px;color:var(--am-muted)}
      .am-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;background:color-mix(in srgb,var(--am-line) 38%,transparent);border-radius:6px;padding:2px 5px;overflow-wrap:anywhere}
      .am-pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;background:var(--am-bg);border:1px solid var(--am-line);border-radius:9px;padding:10px;font:11.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--am-text);margin:0}
      .am-note{font-size:11.5px;color:var(--am-muted);margin-top:7px}
      .am-notice{border:1px solid color-mix(in srgb,var(--am-accent) 35%,var(--am-line));background:color-mix(in srgb,var(--am-accent) 8%,transparent);color:var(--am-text);border-radius:9px;padding:8px 10px;font-size:12px;margin:10px 0}
      .am-error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 35%,var(--am-line));background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 7%,transparent)}
      .am-link{color:var(--am-accent);text-decoration:none;font-weight:600}
      .am-link:hover{text-decoration:underline}
      .am-split{display:grid;grid-template-columns:1.15fr .85fr;gap:12px}
      .am-empty{color:var(--am-muted);font-size:12px;padding:8px 0}
      @media(prefers-color-scheme:dark){.am-root{--am-accent:var(--dsw-alias-state-business-primary,#9b8cff);--am-bg:var(--dsw-alias-bg-base,#17181d);--am-card:var(--dsw-specific-menu,var(--dsw-alias-bg-base,#202128));--am-line:var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,#34353d));--am-text:var(--dsw-alias-label-primary,#f1f2f5);--am-muted:var(--dsw-alias-label-tertiary,#a2a6b1)}}
      @media(max-width:820px){.am-root{max-height:calc(100vh - 64px);padding:16px 14px 34px}.am-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.am-split{grid-template-columns:1fr}.am-title{font-size:19px}}
      @media(max-width:480px){.am-grid{grid-template-columns:1fr}.am-row{align-items:flex-start;flex-direction:column;gap:7px}}
    `

    function ensureStyle() {
      if (typeof document === 'undefined' || !document.head) return
      const id = 'agent-memory-panel-style'
      let style = document.getElementById(id)
      if (!style) {
        style = document.createElement('style')
        style.id = id
        document.head.appendChild(style)
      }
      style.textContent = CSS
    }

    async function post(method, payload) {
      const response = await fetch(`/agent-memory/rpc/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload ?? {}),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok || body?.ok !== true) {
        throw new Error(body?.error?.message || `请求失败（HTTP ${response.status}）`)
      }
      return body.value
    }

    function bytes(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return '0 B'
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / 1024 / 1024).toFixed(1)} MB`
    }

    function Badge({ on, children }) {
      return h('span', { className: 'am-badge', 'data-on': on ? 'true' : 'false' },
        h('span', { className: 'am-dot', 'data-on': on ? 'true' : 'false' }), children)
    }

    function Stat({ label, value, note }) {
      return h('div', { className: 'am-card' },
        h('div', { className: 'am-stat-label' }, label),
        h('div', { className: 'am-stat-value' }, value),
        note ? h('div', { className: 'am-stat-note' }, note) : null)
    }

    function Field({ label, hint, children }) {
      return h('div', { className: 'am-field' },
        h('label', { className: 'am-label' }, label),
        children,
        hint ? h('div', { className: 'am-note' }, hint) : null)
    }

    function Toggle({ on, onChange, disabled }) {
      return h('button', {
        type: 'button', className: 'am-toggle', 'data-on': on ? 'true' : 'false',
        'aria-pressed': on ? 'true' : 'false', 'aria-label': on ? '关闭' : '开启',
        disabled, onClick: onChange,
      })
    }

    function Section({ title, desc, right, children }) {
      return h('div', { className: 'am-section' },
        h('div', { className: 'am-section-head' },
          h('div', null,
            h('div', { className: 'am-section-title' }, title),
            desc ? h('div', { className: 'am-section-desc' }, desc) : null),
          right ? h('div', { className: 'am-actions' }, right) : null),
        children)
    }

    function Overview({ data, form, busy, onRefresh, onDistill, onTestRecall, recallQuery, setRecallQuery, recallResult, notice }) {
      const status = data?.status
      const pending = status?.pending?.files ?? 0
      const active = status?.jobs?.active ?? 0
      const succeeded = status?.jobs?.succeeded ?? 0
      const failed = status?.jobs?.failed ?? 0
      const total = Math.max(1, active + failed)
      return h('div', null,
        notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null,
        h('div', { className: 'am-grid' },
          h(Stat, { label: '索引大小', value: bytes(status?.index?.bytes), note: status?.index?.exists ? 'index.db 已连接' : '未找到 index.db' }),
          h(Stat, { label: '待确认建议', value: pending, note: '等待确认的记忆建议，不是会话积压' }),
          h(Stat, { label: '写入队列', value: active, note: active > 0 ? `活跃任务；已完成 ${succeeded}，失败 ${failed}` : `已追平；已完成 ${succeeded}，失败 ${failed}` }),
          h(Stat, { label: 'MEMORY.md', value: bytes(status?.memory?.bytes), note: status?.memory?.exists ? '注入摘要文件' : '尚未生成' })),
        h('div', { className: 'am-split' },
          h('div', { className: 'am-card' },
            h(Section, {
              title: '队列健康度', desc: '只有活跃写入任务需要处理；已完成/取消的是历史记录',
              right: h('div', { className: 'am-actions' },
                h('button', { className: 'am-btn ghost', disabled: busy === 'refresh', onClick: onRefresh }, busy === 'refresh' ? '刷新中…' : '刷新'),
                h('button', { className: 'am-btn primary', disabled: busy === 'distill' || !status?.commandExists, onClick: onDistill }, busy === 'distill' ? '整理中…' : '整理会话')),
            }),
            h('div', { className: 'am-bar' },
              h('span', { className: 'p', style: { width: `${(failed / total) * 100}%` } }),
              h('span', { className: 'j', style: { width: `${(active / total) * 100}%` } })),
            h('div', { className: 'am-legend' },
              h('span', null, `● 活跃 ${active}`),
              h('span', null, `● 失败 ${failed}`)),
            h('div', { className: 'am-note' }, '“整理会话”只处理蒸馏任务；待确认建议要逐条确认，不会被自动处理。')),
          h('div', { className: 'am-card' },
            h(Section, { title: '测试召回', desc: '直接调用 mem recall，验证索引与预算' }),
            h('div', { className: 'am-actions' },
              h('input', {
                className: 'am-input', value: recallQuery, placeholder: '例如：Clinic 发布流程',
                onChange: (event) => setRecallQuery(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') onTestRecall() },
              }),
              h('button', { className: 'am-btn', disabled: busy === 'recall' || recallQuery.trim() === '', onClick: onTestRecall }, busy === 'recall' ? '召回中…' : '召回')),
            recallResult ? h('pre', { className: 'am-pre', style: { marginTop: 9 } }, recallResult) : null)),
        h('div', { className: 'am-card am-section' },
          h(Section, { title: '运行信息', desc: '这些是插件实际读取的路径，不是示例值' }),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, '记忆 store'),
              h('div', { className: 'am-row-desc' }, status?.store || '未配置')),
            h(Badge, { on: status?.storeExists }, status?.storeExists ? '存在' : '未找到')),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, 'mem 可执行文件'),
              h('div', { className: 'am-row-desc' }, status?.command || '未配置')),
            h(Badge, { on: status?.commandExists }, status?.commandExists ? '可用' : '未找到')),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, '独立模型 API'),
              h('div', { className: 'am-row-desc' }, status?.model?.model ? `${status.model.model} · ${status.model.keyCount ?? 0} 个 Key` : '未配置')),
            h(Badge, { on: Boolean(status?.model?.hasKeys) }, status?.model?.hasKeys ? 'Key 已就绪' : '需要 Key'))))
    }

    function RecallTab({ form, update, onSave, busy, notice }) {
      return h('div', null,
        notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null,
        h('div', { className: 'am-card' },
          h(Section, { title: '自动召回', desc: '在每次新的用户消息前，把相关长期记忆作为一条前置上下文注入。失败不会阻断对话。' }),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, '启用 agent/pre-step 注入'),
              h('div', { className: 'am-row-desc' }, '关闭后 Host 仍加载，只是不调用 recall。')),
            h(Toggle, { on: form.enabled, onChange: () => onSave({ enabled: !form.enabled }) })),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, '子智能体跳过'),
              h('div', { className: 'am-row-desc' }, '避免 subagent 继承父会话记忆，降低噪声。')),
            h(Toggle, { on: form.skipSubagents, onChange: () => onSave({ skipSubagents: !form.skipSubagents }) })),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, '事件类记忆降权'),
              h('div', { className: 'am-row-desc' }, 'event 类记忆排在规则/事实之后，避免流水账挤掉结论')),
            h(Toggle, {
              on: form.deprioritizeEvents !== false,
              onChange: () => onSave({ deprioritizeEvents: form.deprioritizeEvents === false }),
            })),
          h('div', { className: 'am-row' },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, '注入时标注相对时间'),
              h('div', { className: 'am-row-desc' }, '例如 [fact · 3 天前]，让模型判断记忆是否过时')),
            h(Toggle, {
              on: form.relativeTime !== false,
              onChange: () => onSave({ relativeTime: form.relativeTime === false }),
            })),
          h('div', { className: 'am-grid two', style: { marginTop: 12 } },
            h(Field, { label: '最多注入条数', hint: '1–5 条；默认 3' },
              h('input', { className: 'am-input', type: 'number', min: 1, max: 5, value: form.maxItems, onChange: (e) => update({ maxItems: e.target.value }) })),
            h(Field, { label: '字符预算', hint: '200–4000；默认 1200' },
              h('input', { className: 'am-input', type: 'number', min: 200, max: 4000, step: 100, value: form.maxChars, onChange: (e) => update({ maxChars: e.target.value }) })),
            h(Field, { label: 'CLI 超时 (ms)', hint: '超过后静默跳过本轮召回' },
              h('input', { className: 'am-input', type: 'number', min: 200, max: 10000, step: 100, value: form.timeoutMs, onChange: (e) => update({ timeoutMs: e.target.value }) })),
            h(Field, { label: '召回候选数', hint: '交给预算裁剪前的候选条数' },
              h('input', { className: 'am-input', type: 'number', min: 1, max: 10, value: form.limit, onChange: (e) => update({ limit: e.target.value }) }))),
          h('div', { className: 'am-actions' },
            h('button', { className: 'am-btn primary', disabled: busy === 'save', onClick: () => onSave() }, busy === 'save' ? '保存中…' : '保存召回参数'))))
    }

    function ModelTab({ data, form, update, onSave, onTestModel, onAddKey, onRemoveKey, keyValue, setKeyValue, keyLabel, setKeyLabel, busy, testResult, notice }) {
      const model = data?.status?.model
      const keys = Array.isArray(form.keys) ? form.keys : []
      return h('div', null,
        notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null,
        h('div', { className: 'am-card' },
          h(Section, { title: '独立模型 API', desc: '插件直接请求你填写的 OpenAI 兼容端点，不经过 DSH provider，也不需要 dsh-opencode-go。' }),
          h('div', { className: 'am-grid two' },
            h(Field, { label: 'Base URL', hint: '默认 OpenCode Go 的 chat-completions 地址' },
              h('input', { className: 'am-input', value: form.modelBaseUrl || '', placeholder: model?.baseUrl || 'https://opencode.ai/inference/go/openai/v1', onChange: (e) => update({ modelBaseUrl: e.target.value }) })),
            h(Field, { label: '模型', hint: '例如 deepseek-v4.1-flash' },
              h('input', { className: 'am-input', value: form.modelModel || '', placeholder: model?.model || 'deepseek-v4.1-flash', onChange: (e) => update({ modelModel: e.target.value }) }))),
          h('div', { className: 'am-actions' },
            h('button', { className: 'am-btn primary', disabled: busy === 'save', onClick: () => onSave() }, busy === 'save' ? '保存中…' : '保存模型设置'),
            h('button', { className: 'am-btn', disabled: busy === 'model' || keys.length === 0, onClick: onTestModel }, busy === 'model' ? '测试中…' : '测试模型')),
          h('div', { className: 'am-note' }, '直连地址：', h('span', { className: 'am-code' }, model?.baseUrl || form.modelBaseUrl || '未配置')),
          testResult ? h('pre', { className: 'am-pre', style: { marginTop: 10 } }, testResult) : null),
        h('div', { className: 'am-card am-section' },
          h(Section, {
            title: 'API Keys',
            desc: '按列表顺序轮换；某个 Key 返回 401/403/429/5xx 时自动尝试下一个。Key 只保存在本机 secrets.json（0600）。',
          }),
          keys.length === 0
            ? h('div', { className: 'am-notice am-error' }, '还没有 Key。至少添加一个 Key 才能测试模型或调用蒸馏。')
            : keys.map((key, index) => h('div', { className: 'am-row', key: key.id || `${index}` },
              h('div', { className: 'am-row-main' },
                h('div', { className: 'am-row-title' }, `${index + 1}. ${key.label || `Key ${index + 1}`}`),
                h('div', { className: 'am-row-desc' }, h('span', { className: 'am-code' }, key.masked || '••••••••'))),
              h('button', { className: 'am-btn danger', disabled: busy === 'key', onClick: () => onRemoveKey(key.id) }, '删除'))),
          h('div', { className: 'am-grid two', style: { marginTop: 10 } },
            h(Field, { label: '新 API Key', hint: '支持 sk-... 或其他 Bearer Key' },
              h('input', {
                className: 'am-input', type: 'password', value: keyValue,
                placeholder: '粘贴一个 Key', autoComplete: 'off',
                onChange: (e) => setKeyValue(e.target.value),
              })),
            h(Field, { label: '备注（可选）', hint: '例如 主账号 / 备用账号' },
              h('input', { className: 'am-input', value: keyLabel, placeholder: '备用账号', onChange: (e) => setKeyLabel(e.target.value) }))),
          h('div', { className: 'am-actions' },
            h('button', { className: 'am-btn primary', disabled: busy === 'key' || keyValue.trim() === '', onClick: onAddKey }, busy === 'key' ? '添加中…' : '添加 Key')),
          h('div', { className: 'am-note' }, `已保存 ${keys.length} 个 Key；请求会从列表中的下一个 Key 开始轮换。`)))
    }

    function SettingsTab({ data, form, update, onSave, busy, notice }) {
      return h('div', null,
        notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null,
        h('div', { className: 'am-card' },
          h(Section, { title: '后端路径', desc: '换机器或换 venv 时改这里；保存后下一次召回立即使用新值。' }),
          h(Field, { label: 'mem 可执行文件', hint: 'Python venv 里的 mem；不是 mem-mcp' },
            h('input', { className: 'am-input', value: form.command, onChange: (e) => update({ command: e.target.value }) })),
          h(Field, { label: 'AGENT_MEMORY_STORE', hint: '包含 MEMORY.md、.index/index.db、.state 的目录' },
            h('input', { className: 'am-input', value: form.store, onChange: (e) => update({ store: e.target.value }) })),
          h('div', { className: 'am-actions' },
            h('button', { className: 'am-btn primary', disabled: busy === 'save', onClick: () => onSave() }, busy === 'save' ? '保存中…' : '保存路径'))),
        h('div', { className: 'am-card am-section' },
          h(Section, { title: '文档与高级参数', desc: '文档地址会显示在“文档”页；高级参数一般不用改。' }),
          h(Field, { label: '文档地址' },
            h('input', { className: 'am-input', value: form.docsUrl, onChange: (e) => update({ docsUrl: e.target.value }) })),
          h('div', { className: 'am-grid two' },
            h(Field, { label: 'query 最大字符', hint: '默认 2000' },
              h('input', { className: 'am-input', type: 'number', min: 200, max: 8000, value: form.maxQueryChars, onChange: (e) => update({ maxQueryChars: e.target.value }) })),
            h(Field, { label: '去重窗口 (ms)', hint: '同一 agent 内已注入记忆的抑制时间' },
              h('input', { className: 'am-input', type: 'number', min: 0, max: 86400000, step: 60000, value: form.dedupeTtlMs, onChange: (e) => update({ dedupeTtlMs: e.target.value }) }))),
          h('div', { className: 'am-actions' },
            h('button', { className: 'am-btn primary', disabled: busy === 'save', onClick: () => onSave() }, busy === 'save' ? '保存中…' : '保存设置'))))
    }

    function DocsTab({ form, update, onSave, onOpenDocs, busy, notice }) {
      const links = [
        ['本项目 README', '安装、配置、召回协议与限制', 'https://github.com/tao1020/dsh-agent-memory-mcp#readme'],
        ['本项目 AGENTS.md', '上游来源、固定 commit、改动边界', 'https://github.com/tao1020/dsh-agent-memory-mcp/blob/main/AGENTS.md'],
        ['agent-memory 上游', 'Python 内核与 MCP 工具', 'https://github.com/tigerless-labs/agent-memory'],
        ['dsh-prime-memory', 'UI/自动召回的设计参考（MIT）', 'https://github.com/drscrewdriver/dsh-prime-memory'],
        ['DSH 插件文档', 'Host/Client 插件 API', 'https://github.com/deepseek-ai/dsh'],
      ]
      return h('div', null,
        notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null,
        h('div', { className: 'am-card' },
          h(Section, { title: '文档地址', desc: '这个地址会作为插件里的“打开文档”入口。' }),
          h('div', { className: 'am-actions' },
            h('input', { className: 'am-input', value: form.docsUrl, onChange: (e) => update({ docsUrl: e.target.value }) }),
            h('button', { className: 'am-btn primary', disabled: busy === 'save', onClick: () => onSave() }, busy === 'save' ? '保存中…' : '保存'),
            h('button', { className: 'am-btn', onClick: onOpenDocs }, '打开'))),
        h('div', { className: 'am-card am-section' },
          h(Section, { title: '参考链接', desc: '代码只借鉴设计；许可证和来源写在 NOTICE/AGENTS。' }),
          links.map(([title, desc, url]) => h('div', { className: 'am-row', key: url },
            h('div', { className: 'am-row-main' },
              h('div', { className: 'am-row-title' }, h('a', { className: 'am-link', href: url, target: '_blank', rel: 'noreferrer' }, title)),
              h('div', { className: 'am-row-desc' }, desc)),
            h('a', { className: 'am-link', href: url, target: '_blank', rel: 'noreferrer' }, '打开')))),
        h('div', { className: 'am-card am-section' },
          h(Section, { title: '快速使用', desc: '插件安装后无需额外端口或 launchd；后台蒸馏仍由现有 worker 负责。' }),
          h('pre', { className: 'am-pre' }, '1. 在“设置”里确认 mem 路径和 store。\n2. 在“召回”里开启自动注入。\n3. 新开一轮对话，插件会在用户消息前注入相关记忆。\n4. “概览 → 整理”可手动 drain 3 个任务。')))
    }

    function SidePanelEntry(props) {
      const requested = Number(props?.size)
      const edge = Number.isFinite(requested) && requested > 0 ? requested : 17
      return h('svg', {
        className: 'am-side-icon', width: edge, height: edge,
        viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: '1.8', strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('rect', { x: '7', y: '7', width: '10', height: '10', rx: '2' }),
        h('path', { d: 'M9 3v2M12 3v2M15 3v2M9 19v2M12 19v2M15 19v2M3 9h2M3 12h2M3 15h2M19 9h2M19 12h2M19 15h2' }),
        h('path', { d: 'M10 10h4v4h-4z' }))
    }

    const PROPOSAL_KIND_LABELS = {
      'abstract-review': '摘要复核',
      merge: '合并',
      supersede: '取代',
    }

    function proposalKindLabel(kind) {
      return PROPOSAL_KIND_LABELS[kind] ?? (kind || '未知类型')
    }

    function HealthTab({ health, loading, onReload, notice }) {
      const inspect = health?.inspect ?? null
      const proposals = health?.proposals ?? null
      const dream = health?.dream ?? null
      const errors = Array.isArray(health?.errors) ? health.errors : []
      const byKind = proposals?.byKind ?? {}
      const kindOrder = ['merge', 'supersede', 'abstract-review']
      const kindNotes = kindOrder.map((kind) => `${proposalKindLabel(kind)} ${byKind[kind] ?? 0}`)
      for (const [kind, count] of Object.entries(byKind)) {
        if (!kindOrder.includes(kind)) kindNotes.push(`${proposalKindLabel(kind)} ${count}`)
      }
      const groups = Object.entries(byKind)
        .sort((a, b) => b[1] - a[1])
        .map(([kind, count]) => ({
          kind,
          count,
          items: (proposals?.sample ?? []).filter((item) => (item.kind || 'unknown') === kind),
        }))
      return h('div', null,
        notice ? h('div', { className: `am-notice ${notice.error ? 'am-error' : ''}` }, notice.text) : null,
        h('div', { className: 'am-card' },
          h(Section, {
            title: '记忆体检',
            desc: '直接读取 mem inspect / proposals / dream-status；提案命令较慢（约 8 秒），不参与面板的自动刷新。',
            right: h('button', { className: 'am-btn primary', disabled: loading, onClick: onReload },
              loading ? '体检中…（约 8 秒）' : '重新体检'),
          }),
          errors.length > 0
            ? h('div', { className: 'am-notice am-error' },
              h('div', null, '部分命令失败，已显示可用数据'),
              h('div', { className: 'am-row-desc' }, errors.map((error) => `${error.cmd}：${error.message}`).join('；')))
            : null,
          !health ? h('div', { className: 'am-empty' }, loading ? '正在读取记忆体检数据…' : '还没有体检数据，点“重新体检”开始。') : null,
          health && Number.isFinite(health.elapsedMs)
            ? h('div', { className: 'am-note' }, `耗时 ${health.elapsedMs}ms（三条命令并行执行）`)
            : null),
        health ? h('div', { className: 'am-grid am-section' },
          h(Stat, {
            label: '待确认提案',
            value: proposals ? proposals.count : '—',
            note: proposals ? kindNotes.join(' · ') : '提案命令失败',
          }),
          h(Stat, {
            label: '失效记忆',
            value: inspect && inspect.invalid !== null ? inspect.invalid : '—',
            note: inspect && inspect.total !== null ? `共 ${inspect.total} 条` : 'inspect 命令失败',
          }),
          h(Stat, {
            label: 'Dream 状态',
            value: dream?.status ?? '—',
            note: dream && dream.sessionsSince !== null ? `已 ${dream.sessionsSince} 个会话未跑` : 'dream-status 命令失败',
          })) : null,
        health ? h('div', { className: 'am-card am-section' },
          h(Section, {
            title: '待确认提案清单',
            desc: proposals && proposals.count > 0
              ? `共 ${proposals.count} 条，按类型分组；最多显示 ${Math.min((proposals.sample ?? []).length, 20)} 条样本`
              : '来自 mem proposals --json',
          }),
          groups.length === 0
            ? h('div', { className: 'am-empty' }, '没有待确认的提案。')
            : groups.map((group) => h('div', { key: group.kind, className: 'am-section' },
              h('div', { className: 'am-section-title' }, `${proposalKindLabel(group.kind)} · ${group.count}`),
              group.items.length === 0
                ? h('div', { className: 'am-empty' }, '这次返回的样本里没有这一类。')
                : group.items.map((item, index) => h('div', { className: 'am-row', key: item.id || `${group.kind}-${index}` },
                  h('div', { className: 'am-row-main' },
                    h('div', { className: 'am-row-title' }, proposalKindLabel(item.kind || group.kind)),
                    h('div', { className: 'am-row-desc' }, item.reason || '没有给出原因'),
                    (item.targets ?? []).length > 0
                      ? h('div', { className: 'am-row-desc' }, '目标：', h('span', { className: 'am-code' }, (item.targets ?? []).join(' / ')))
                      : null,
                    item.evidence
                      ? h('div', { className: 'am-row-desc' }, h('span', { className: 'am-code' }, item.evidence))
                      : null)))))) : null)
    }

    function Panel(props) {
      const [data, setData] = useState(null)
      const [form, setForm] = useState(null)
      const [tab, setTab] = useState('overview')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [query, setQuery] = useState('')
      const [recallResult, setRecallResult] = useState('')
      const [testResult, setTestResult] = useState('')
      const [keyValue, setKeyValue] = useState('')
      const [keyLabel, setKeyLabel] = useState('')
      const [health, setHealth] = useState(null)
      const [healthBusy, setHealthBusy] = useState(false)
      const noticeTimer = useRef(null)

      const call = useCallback((method, payload) => {
        if (typeof props.rpc === 'function') return props.rpc(method, payload)
        return post(method, payload)
      }, [props.rpc])

      const flash = useCallback((text, error = false) => {
        setNotice({ text, error })
        if (noticeTimer.current) clearTimeout(noticeTimer.current)
        noticeTimer.current = setTimeout(() => setNotice(null), 5000)
      }, [])

      const load = useCallback(async (quiet = false) => {
        if (!quiet) setBusy('refresh')
        try {
          const value = await call('status')
          setData(value)
          setForm(value.settings)
        } catch (error) {
          flash(error.message, true)
        } finally {
          if (!quiet) setBusy('')
        }
      }, [call, flash])

      useEffect(() => {
        ensureStyle()
      }, [])

      useEffect(() => {
        load()
        const timer = setInterval(() => load(true), 20000)
        return () => {
          clearInterval(timer)
          if (noticeTimer.current) clearTimeout(noticeTimer.current)
        }
      }, [load])

      const update = useCallback((patch) => {
        setForm((current) => ({ ...(current ?? {}), ...patch }))
      }, [])

      const save = useCallback(async (patch = {}) => {
        setBusy('save')
        try {
          const next = { ...(form ?? {}), ...patch }
          const value = await call('settings-set', { settings: next })
          setForm(value.settings)
          setData((current) => current ? { ...current, settings: value.settings } : current)
          flash('设置已保存')
          await load(true)
        } catch (error) {
          flash(error.message, true)
        } finally {
          setBusy('')
        }
      }, [call, flash, form, load])

      const addKey = useCallback(async () => {
        setBusy('key')
        try {
          await call('key-add', { key: keyValue, label: keyLabel })
          setKeyValue('')
          setKeyLabel('')
          flash('API Key 已保存')
          await load(true)
        } catch (error) {
          flash(error.message, true)
        } finally {
          setBusy('')
        }
      }, [call, flash, keyLabel, keyValue, load])

      const removeKey = useCallback(async (id) => {
        setBusy('key')
        try {
          await call('key-remove', { id })
          flash('API Key 已删除')
          await load(true)
        } catch (error) {
          flash(error.message, true)
        } finally {
          setBusy('')
        }
      }, [call, flash, load])

      const refresh = useCallback(() => load(), [load])

      const testRecall = useCallback(async () => {
        setBusy('recall')
        try {
          const value = await call('recall', { query })
          setRecallResult(`${value.count} 条候选 → ${value.ids.length} 条注入 · ${value.elapsedMs}ms\n\n${value.text}`)
        } catch (error) {
          setRecallResult('')
          flash(error.message, true)
        } finally {
          setBusy('')
        }
      }, [call, flash, query])

      const testModel = useCallback(async () => {
        setBusy('model')
        try {
          const value = await call('test-model', {})
          setTestResult(`${value.model} · ${value.keyCount} 个 Key · ${value.elapsedMs}ms\n\n${value.text}`)
        } catch (error) {
          setTestResult('')
          flash(error.message, true)
        } finally {
          setBusy('')
        }
      }, [call, flash])

      // Health takes ~8s because of mem proposals, so load it only on demand
      // instead of in the 20s refresh loop.
      const loadHealth = useCallback(async () => {
        setHealthBusy(true)
        try {
          const value = await call('health')
          setHealth(value)
        } catch (error) {
          flash(error.message, true)
        } finally {
          setHealthBusy(false)
        }
      }, [call, flash])

      useEffect(() => {
        if (tab !== 'health' || health !== null) return
        loadHealth()
      }, [tab, health, loadHealth])

      const distill = useCallback(async () => {
        setBusy('distill')
        try {
          const value = await call('distill', { max: 3 })
          if ((value.count ?? 0) === 0) {
            flash('没有可整理的会话；待处理的是记忆建议，不是蒸馏队列')
          } else {
            flash(`已整理 ${value.count} 个会话（${value.elapsedMs}ms）`)
          }
          setRecallResult(value.preview || '')
          await load(true)
        } catch (error) {
          flash(error.message, true)
        } finally {
          setBusy('')
        }
      }, [call, flash, load])

      const openDocs = useCallback(() => {
        const url = String(form?.docsUrl ?? '').trim()
        if (!/^https?:\/\//i.test(url)) {
          flash('文档地址必须是 http(s) URL', true)
          return
        }
        window.open(url, '_blank', 'noopener,noreferrer')
      }, [flash, form])

      if (!form || !data) {
        return h('div', { className: 'am-root' },
          h('div', { className: 'am-hero' },
            h('div', { className: 'am-kicker' }, 'Agent Memory'),
            h('div', { className: 'am-title' }, '正在读取记忆状态…'),
            h('div', { className: 'am-sub' }, notice?.text ?? '连接本地 store 和 DSH Host。')))
      }

      const status = data.status
      const active = tab
      return h('div', { className: 'am-root' },
        h('div', { className: 'am-hero' },
          h('div', { className: 'am-kicker' }, 'Agent Memory · DSH Plugin'),
          h('div', { className: 'am-title' }, '长期记忆，自动带到下一轮'),
          h('div', { className: 'am-sub' }, '每轮只注入与当前问题相关的少量记忆。失败静默放行；所有写入仍由本地 store 和现有 worker 完成。'),
          h('div', { className: 'am-badges' },
            h(Badge, { on: form.enabled }, form.enabled ? '自动召回开启' : '自动召回关闭'),
            h(Badge, { on: status.commandExists }, status.commandExists ? 'mem 可用' : 'mem 未找到'),
            h(Badge, { on: status.storeExists }, status.storeExists ? 'store 已连接' : 'store 未找到'),
            h(Badge, { on: Boolean(status.model?.hasKeys) }, status.model?.hasKeys ? `${status.model.model} · ${status.model.keyCount} Key` : '未配置模型 Key'))),
        h('div', { className: 'am-tabs' },
          [['overview', '概览'], ['health', '体检'], ['recall', '召回'], ['model', '模型'], ['settings', '设置'], ['docs', '文档']].map(([id, label]) =>
            h('button', { key: id, className: 'am-tab', 'data-active': active === id ? 'true' : 'false', onClick: () => setTab(id) }, label))),
        active === 'overview' ? h(Overview, {
          data, form, busy, onRefresh: refresh, onDistill: distill, onTestRecall: testRecall,
          recallQuery: query, setRecallQuery: setQuery, recallResult, notice,
        }) : null,
        active === 'health' ? h(HealthTab, { health, loading: healthBusy, onReload: loadHealth, notice }) : null,
        active === 'recall' ? h(RecallTab, { form, update, onSave: save, busy, notice }) : null,
        active === 'model' ? h(ModelTab, {
          data, form, update, onSave: save, onTestModel: testModel,
          onAddKey: addKey, onRemoveKey: removeKey,
          keyValue, setKeyValue, keyLabel, setKeyLabel, busy, testResult, notice,
        }) : null,
        active === 'settings' ? h(SettingsTab, {
          data, form, update, onSave: save, busy, notice,
        }) : null,
        active === 'docs' ? h(DocsTab, { form, update, onSave: save, onOpenDocs: openDocs, busy, notice }) : null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureStyle()
        const rpc = (method, payload) => post(method, payload)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'agent-memory',
          order: 5,
          label: '记忆',
          inject: () => ({ rpc }),
        }, Panel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'agent-memory',
          order: 7,
          label: '记忆',
        }, SidePanelEntry))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'agent-memory',
          inject: () => ({ rpc }),
        }, Panel))
      },
    }
  },
})
